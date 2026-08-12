import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { FirebaseAuthGuard } from './firebase-auth.guard';

jest.mock('./firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  verifyFirebaseIdToken: jest.fn(),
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

  const guardFor = (claims: unknown) => {
    const userModel = { findOne: jest.fn() } as never;
    const jwtService = { verify: jest.fn(() => claims) } as never;
    return new FirebaseAuthGuard(userModel, jwtService);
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
    const guard = guardFor({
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
    const guard = guardFor({ email: 'member@example.com' });
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request['user']).toBeUndefined();
  });

  it('given a refresh token > then still rejects it as an access credential', async () => {
    const guard = guardFor({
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
    const guard = guardFor({ firebaseId: 'firebase-uid', userId: USER_ID });
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect((request['user'] as { sub: string }).sub).toBe(USER_ID);
  });

  /**
   * A blank/whitespace userId is not a subject. Without this it would sail past
   * a bare `!== undefined` check and reach the money paths as an empty string.
   */
  it('given a blank userId > then rejects it as having no subject', async () => {
    const guard = guardFor({ userId: '   ' });
    const { context } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
