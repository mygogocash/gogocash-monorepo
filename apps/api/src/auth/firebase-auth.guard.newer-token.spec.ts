import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';
import { OptionalFirebaseAuthGuard } from './optional-firebase-auth.guard';

jest.mock('./firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  verifyFirebaseIdToken: jest.fn(),
  verifyFirebaseIdTokenWithProject: jest.fn(async () => {
    throw new Error('not a Firebase ID token');
  }),
}));

/**
 * #4430 item 2: the guard caches each account's session_version for 60 s per
 * process. An email change bumps it and hands the device that made it a token
 * at the new version, so a token NEWER than the cache means the cache is stale.
 */
const SECRET = 'newer-token-spec-secret';
const USER_ID = '64c0000000000000000000f7';
const jwt = new JwtService({});
const tokenAt = (session_version: number) =>
  jwt.sign(
    { userId: USER_ID, firebaseId: 'uid-f', session_version },
    { secret: SECRET },
  );
const contextFor = (token: string) => {
  const request: Record<string, unknown> = {
    headers: { authorization: `Bearer ${token}` },
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
};

describe('FirebaseAuthGuard: a token newer than the cached session_version (#4430 item 2)', () => {
  const savedSecret = process.env.JWT_SECRET;
  let stored: { session_version: number };
  let findOne: jest.Mock;
  let guard: FirebaseAuthGuard;

  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterAll(() => {
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
  });
  beforeEach(() => {
    resetSessionVersionCacheForTests();
    stored = { session_version: 3 };
    findOne = jest.fn(() => ({
      lean: () => ({ exec: async () => ({ ...stored }) }),
    }));
    guard = new FirebaseAuthGuard(
      new MongoMemberGuardAccountsAdapter({ findOne } as never),
      jwt,
    );
  });

  it('given the cache holds 3 and the account moved to 4 > then a version-4 token reads the account once more and is let in', async () => {
    await expect(
      guard.canActivate(contextFor(tokenAt(3)).context),
    ).resolves.toBe(true);
    stored.session_version = 4;

    await expect(
      guard.canActivate(contextFor(tokenAt(4)).context),
    ).resolves.toBe(true);
    expect(findOne).toHaveBeenCalledTimes(2);
  });

  it('PIN: given the cache holds 4 > then an older token is refused without another read', async () => {
    stored.session_version = 4;
    await expect(
      guard.canActivate(contextFor(tokenAt(4)).context),
    ).resolves.toBe(true);

    await expect(
      guard.canActivate(contextFor(tokenAt(3)).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it('PIN: given the second read fails > then the newer token is refused, not waved through', async () => {
    await expect(
      guard.canActivate(contextFor(tokenAt(3)).context),
    ).resolves.toBe(true);
    findOne.mockImplementation(() => ({
      lean: () => ({
        exec: async () => {
          throw new Error('database unavailable');
        },
      }),
    }));

    await expect(
      guard.canActivate(contextFor(tokenAt(4)).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('given an optional-auth route and a stale cache > then a newer token is the member, not a guest', async () => {
    const optional = new OptionalFirebaseAuthGuard(guard, jwt);
    await expect(
      guard.canActivate(contextFor(tokenAt(3)).context),
    ).resolves.toBe(true);
    stored.session_version = 4;
    const { context, request } = contextFor(tokenAt(4));

    await expect(optional.canActivate(context)).resolves.toBe(true);
    expect(request.user).toMatchObject({ sub: USER_ID, userId: USER_ID });
  });
});
