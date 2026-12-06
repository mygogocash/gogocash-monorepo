import 'reflect-metadata';

import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';

jest.mock('./firebase-admin.provider', () => ({
  __esModule: true,
  getAdminAuth: jest.fn(() => ({ verifyIdToken: jest.fn() })),
  verifyFirebaseIdToken: jest.fn(async () => {
    throw new Error('not used here');
  }),
  verifyFirebaseIdTokenWithProject: jest.fn(async () => {
    throw new Error('not a Firebase ID token');
  }),
  getSecondaryAdminAuth: jest.fn(() => null),
}));

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { verifyFirebaseIdToken } from './firebase-admin.provider';
import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';

/**
 * #4430 item 2 (founder decision "other devices"): POST /auth/email/change
 * ends every session of the account in the change's own write and hands the
 * device that made it a fresh pair, so only the other devices sign in again.
 * Real AuthService and AuthController; the member store and the proof store
 * are fakes. A Google member is the default so no Firebase password token is
 * needed; a password member (#5169) sends the new address's password token.
 */
const SECRET = 'email-change-sessions-spec-secret';
const MEMBER = new Types.ObjectId('64c0000000000000000000f6');
const OLD_EMAIL = 'member.f@gmail.com';
const NEW_EMAIL = 'fresh.f@gogocash.co';

function makeHarness(overrides: Record<string, unknown> = {}) {
  const member = {
    _id: MEMBER,
    id_firebase: 'google-uid-f',
    provider: 'google.com',
    email: OLD_EMAIL,
    email_verified: true,
    session_version: 3,
    ...overrides,
  };
  const findOne = jest.fn(async (filter: Record<string, unknown>) =>
    '_id' in filter ? member : null,
  );
  // Mirrors the fields of UserService.replaceVerifiedEmail the fresh pair
  // reads: the new address's password login becomes the account's id_password.
  const replaceVerifiedEmail = jest.fn(
    async (
      _id: unknown,
      _expectedEmail: unknown,
      _newEmail: unknown,
      passwordUid?: string,
      _oldPasswordLogins?: unknown,
      _endsSessionsAt?: unknown,
    ) => ({
      ...member,
      ...(passwordUid ? { id_password: passwordUid } : {}),
      email: NEW_EMAIL,
      session_version: 4,
    }),
  );
  const userService = {
    findOne,
    firebaseLoginHeldByAnotherAccount: jest.fn(async () => false),
    replaceVerifiedEmail,
  };
  const reauthProofs = { consume: jest.fn(async () => ({ ok: true })) };
  const config = { get: jest.fn(() => SECRET) };
  const unused = {} as never;
  const service = new AuthService(
    config as never,
    userService as never,
    new JwtService({}),
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    undefined,
    reauthProofs as never,
  );
  const notifications = { dispatch: jest.fn(async () => ({ status: 'sent' })) };
  const controller = new AuthController(
    service,
    {} as never,
    {} as never,
    {} as never,
    notifications as never,
    {} as never,
  );
  const changeEmail = async (extra: Record<string, unknown> = {}) =>
    (await controller.changeEmail(
      { user: { sub: MEMBER.toHexString() } } as never,
      {
        temp_token: await service.generateTempToken(NEW_EMAIL),
        reauth_proof: 'proof-1',
        ...extra,
      } as never,
    )) as Record<string, unknown>;
  return { changeEmail, notifications, replaceVerifiedEmail, service };
}

const contextWith = (token: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
    }),
  }) as unknown as ExecutionContext;

describe('POST /auth/email/change keeps this device and ends the others (#4430 item 2)', () => {
  const savedSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterAll(() => {
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
  });
  beforeEach(() => {
    resetSessionVersionCacheForTests();
  });

  it('then it answers exactly { user, token, refresh_token }, a fresh pair at the new session_version, and the change asked its own write to end every session', async () => {
    const { changeEmail, notifications, replaceVerifiedEmail } = makeHarness();
    const before = Date.now();

    const result = await changeEmail();

    expect(Object.keys(result).sort()).toEqual([
      'refresh_token',
      'token',
      'user',
    ]);
    expect(result.user).toMatchObject({ email: NEW_EMAIL });
    const jwt = new JwtService({});
    const access = jwt.verify(String(result.token), { secret: SECRET });
    // '' is the claim's "no password login" (#3664): present, not dropped.
    expect(access).toMatchObject({
      userId: MEMBER.toHexString(),
      firebaseId: 'google-uid-f',
      passwordLoginId: '',
      session_version: 4,
    });
    expect(access.typ).toBeUndefined();
    const refresh = jwt.verify(String(result.refresh_token), {
      secret: SECRET,
    });
    expect(refresh).toMatchObject({
      userId: MEMBER.toHexString(),
      passwordLoginId: '',
      session_version: 4,
      typ: 'refresh',
    });
    const endedAt = replaceVerifiedEmail.mock.calls[0][5];
    expect(endedAt).toBeInstanceOf(Date);
    expect((endedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect(notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: MEMBER.toHexString(),
        event: 'security.email_changed',
      }),
    );
  });

  it("given a password member > then both tokens of the fresh pair carry the account's current password login, the one this change added (#5169)", async () => {
    // The app offers Change password when its Firebase password user is this
    // login or `firebaseId`. The API never reads the claim back, so only a
    // test sees it: a member who changed email must not be offered the retired
    // main login, and must not lose the new one.
    (verifyFirebaseIdToken as jest.Mock).mockResolvedValueOnce({
      uid: 'pw-uid-new',
      email: NEW_EMAIL,
      firebase: { sign_in_provider: 'password' },
    });
    const { changeEmail, replaceVerifiedEmail } = makeHarness({
      id_firebase: 'pw-uid-f',
      provider: 'password',
    });

    const result = await changeEmail({ idToken: 'new-pw' });

    expect(replaceVerifiedEmail.mock.calls[0][3]).toBe('pw-uid-new');
    expect(replaceVerifiedEmail.mock.calls[0][4]).toEqual({
      remove: [],
      retire: ['pw-uid-f'],
    });
    const jwt = new JwtService({});
    expect(jwt.verify(String(result.token), { secret: SECRET })).toMatchObject({
      firebaseId: 'pw-uid-f',
      passwordLoginId: 'pw-uid-new',
      session_version: 4,
    });
    expect(
      jwt.verify(String(result.refresh_token), { secret: SECRET }),
    ).toMatchObject({
      firebaseId: 'pw-uid-f',
      passwordLoginId: 'pw-uid-new',
      session_version: 4,
      typ: 'refresh',
    });
  });

  it('given a process that cached the old version > then the fresh token is let in and a token from before the change is refused', async () => {
    const { changeEmail, service } = makeHarness();
    const stored = { session_version: 3 };
    const findOne = jest.fn(() => ({
      lean: () => ({ exec: async () => ({ ...stored }) }),
    }));
    const guard = new FirebaseAuthGuard(
      new MongoMemberGuardAccountsAdapter({ findOne } as never),
      new JwtService({}),
    );
    const otherDevice = await service.issueSessionTokens({
      userId: MEMBER.toHexString(),
      session_version: 3,
      firebaseId: 'google-uid-f',
    });
    // Before the change this process caches version 3 for the member.
    await expect(
      guard.canActivate(contextWith(otherDevice.token)),
    ).resolves.toBe(true);

    const result = await changeEmail();
    stored.session_version = 4; // what the change's own write left

    await expect(
      guard.canActivate(contextWith(String(result.token))),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(contextWith(otherDevice.token)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
