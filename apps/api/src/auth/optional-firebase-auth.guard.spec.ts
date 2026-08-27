import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from './optional-firebase-auth.guard';

describe('OptionalFirebaseAuthGuard', () => {
  let jwtVerify: jest.Mock;
  let firebaseCanActivate: jest.Mock;
  let liveSessionVersion: jest.Mock;
  let guard: OptionalFirebaseAuthGuard;

  const contextFor = (authorization?: string) => {
    const request: Record<string, unknown> = {
      headers: authorization ? { authorization } : {},
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
    return { context, request };
  };

  beforeEach(() => {
    jwtVerify = jest.fn();
    firebaseCanActivate = jest.fn();
    liveSessionVersion = jest.fn().mockResolvedValue(0);
    const jwtService = { verify: jwtVerify } as unknown as JwtService;
    const firebaseAuthGuard = {
      canActivate: firebaseCanActivate,
      liveSessionVersion,
    } as unknown as FirebaseAuthGuard;
    guard = new OptionalFirebaseAuthGuard(firebaseAuthGuard, jwtService);
  });

  it('given no Authorization > then returns true without setting user or calling Firebase', async () => {
    const { context, request } = contextFor();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(jwtVerify).not.toHaveBeenCalled();
    expect(firebaseCanActivate).not.toHaveBeenCalled();
  });

  it('given a valid backend JWT > then sets request.user.sub from userId', async () => {
    jwtVerify.mockReturnValue({
      userId: '68bf99fed9667685c1637607',
      role: 'user',
    });
    const { context, request } = contextFor('Bearer valid.backend.jwt');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: '68bf99fed9667685c1637607',
      role: 'user',
      sub: '68bf99fed9667685c1637607',
    });
    expect(firebaseCanActivate).not.toHaveBeenCalled();
  });

  it('given a garbage bearer > then returns true with no user and never calls Firebase JWKS', async () => {
    jwtVerify.mockImplementation(() => {
      throw new Error('invalid token');
    });
    const { context, request } = contextFor('Bearer totally-garbage-token');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(firebaseCanActivate).not.toHaveBeenCalled();
  });

  it('given a refresh or OTP-shaped JWT > then stays anonymous', async () => {
    jwtVerify.mockReturnValue({
      userId: '68bf99fed9667685c1637607',
      typ: 'refresh',
    });
    const { context, request } = contextFor('Bearer refresh.token');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(liveSessionVersion).not.toHaveBeenCalled();
  });

  it('given a revoked session_version > then ranks as guest', async () => {
    jwtVerify.mockReturnValue({
      userId: '68bf99fed9667685c1637607',
      session_version: 1,
    });
    liveSessionVersion.mockResolvedValue(2);
    const { context, request } = contextFor('Bearer revoked.access');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });
});
