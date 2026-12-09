import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';

jest.mock('./firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  verifyFirebaseIdToken: jest.fn(),
  verifyFirebaseIdTokenWithProject: jest.fn(async () => {
    throw new Error('not a Firebase ID token');
  }),
}));

/**
 * Path 1 of the guard — the backend-issued JWT fast path.
 *
 * `firebase-auth.guard.spec.ts` stubs `jwtService.verify` to throw on every
 * test so that suite only ever exercises the Firebase ID-token path. Path 1 had
 * no coverage, which is how the OTP temp token below went unnoticed:
 * `AuthService.generateTempToken` signs `{ email, type: 'otp_verified' }` with
 * the SAME `JWT_SECRET` the guard verifies with, the refresh-token check reads
 * `typ` (not `type`) so it does not catch it, and the resulting `sub` is
 * `undefined` while the guard still returns true — an authenticated request
 * with no user behind it. The controller hands that token to the client.
 */
describe('FirebaseAuthGuard (backend JWT path)', () => {
  const USER_ID = '68bf99fed9667685c1637607';

  const guardFor = (
    claims: unknown,
    stored: { disabled?: boolean; session_version?: number } | null = {
      session_version: 0,
    },
  ) => {
    const findOne = jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(stored) }),
    }));
    const userModel = { findOne } as never;
    const jwtService = { verify: jest.fn(() => claims) } as never;
    return {
      findOne,
      guard: new FirebaseAuthGuard(
        new MongoMemberGuardAccountsAdapter(userModel),
        jwtService,
      ),
    };
  };

  const contextFor = () => {
    const request: Record<string, unknown> = {
      headers: { authorization: 'Bearer any-backend-jwt' },
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
    return { context, request };
  };

  it('given an otp_verified temp token > then rejects it instead of authenticating a request with no user', async () => {
    const { guard } = guardFor({
      email: 'member@example.com',
      type: 'otp_verified',
    });
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request['user']).toBeUndefined();
  });

  it('given a backend token carrying no userId > then rejects rather than passing through with sub undefined', async () => {
    const { guard } = guardFor({ email: 'member@example.com' });
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request['user']).toBeUndefined();
  });

  it('given a refresh token > then still rejects it as an access credential', async () => {
    const { guard } = guardFor({
      firebaseId: 'firebase-uid',
      typ: 'refresh',
      userId: USER_ID,
    });
    const { context } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  /**
   * The regression that matters most: tightening Path 1 must not lock out the
   * real access token. `generateToken` signs exactly this shape.
   */
  it('given a genuine backend access token > then authenticates and resolves sub to the userId', async () => {
    const { guard } = guardFor({ firebaseId: 'firebase-uid', userId: USER_ID });
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect((request['user'] as { sub: string }).sub).toBe(USER_ID);
  });

  /**
   * A blank/whitespace userId is not a subject. Without this it would sail past
   * a bare `!== undefined` check and reach the money paths as an empty string.
   */
  it('given a blank userId > then rejects it as having no subject', async () => {
    const { guard } = guardFor({ userId: '   ' });
    const { context } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  /*
   * #1880 — before this, Path 1 did no DB read at all: it set `request['user']`
   * from the claims and returned. That is why "sign out everywhere" could not
   * work, and why even `disabled: true` left live access tokens usable until
   * they expired, up to 24 hours later.
   *
   * Founder call: revocation must take effect within a minute, so the version
   * is checked on EVERY request, behind a 60s cache to keep the hot path off
   * the database.
   */
  describe('session_version revocation', () => {
    beforeEach(() => {
      resetSessionVersionCacheForTests();
    });

    it('given a token whose session_version is stale > then rejects it', async () => {
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', session_version: 3, userId: USER_ID },
        { session_version: 4 },
      );
      const { context, request } = contextFor();

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request['user']).toBeUndefined();
    });

    it('given a token whose session_version matches > then authenticates', async () => {
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', session_version: 4, userId: USER_ID },
        { session_version: 4 },
      );
      const { context } = contextFor();

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given a legacy token minted before this field existed > then still authenticates', async () => {
      // Expand/migrate/contract: tokens already in the wild carry no
      // `session_version`, and rows predating the field have none either. Both
      // read as 0, so nobody is signed out by the deploy itself.
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', userId: USER_ID },
        {},
      );
      const { context } = contextFor();

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given a legacy token after a revocation > then rejects it', async () => {
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', userId: USER_ID },
        { session_version: 1 },
      );
      const { context } = contextFor();

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('given the account was disabled > then rejects within the same window', async () => {
      // The other half of #1880: `disabled` was only ever checked at refresh,
      // so disabling an account left its access tokens working for up to a day.
      // The guard already loads the row for the version — checking it here
      // costs nothing and closes that gap.
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', session_version: 0, userId: USER_ID },
        { disabled: true, session_version: 0 },
      );
      const { context, request } = contextFor();

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request['user']).toBeUndefined();
    });

    it('given the account no longer exists > then rejects rather than trusting the claims', async () => {
      const { guard } = guardFor(
        { firebaseId: 'firebase-uid', userId: USER_ID },
        null,
      );
      const { context } = contextFor();

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('given repeated requests > then the version is read once and served from cache', async () => {
      const { findOne, guard } = guardFor(
        { firebaseId: 'firebase-uid', session_version: 0, userId: USER_ID },
        { session_version: 0 },
      );

      await guard.canActivate(contextFor().context);
      await guard.canActivate(contextFor().context);
      await guard.canActivate(contextFor().context);

      // A per-request database read on every authenticated call is exactly what
      // the cache exists to avoid.
      expect(findOne).toHaveBeenCalledTimes(1);
    });

    it('given the database read fails and nothing is cached > then rejects rather than skipping the check', async () => {
      const findOne = jest.fn(() => ({
        lean: () => ({ exec: () => Promise.reject(new Error('mongo down')) }),
      }));
      const guard = new FirebaseAuthGuard(
        new MongoMemberGuardAccountsAdapter({ findOne } as never),
        {
          verify: jest.fn(() => ({
            firebaseId: 'firebase-uid',
            userId: USER_ID,
          })),
        } as never,
      );
      const { context } = contextFor();

      // Fail closed. Serving the request would mean silently skipping a
      // security control, which is the failure mode this ticket exists to fix.
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
});
