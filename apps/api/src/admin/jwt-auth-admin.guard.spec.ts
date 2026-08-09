import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import { ADMIN_REFRESH_TOKEN_TYPE } from './session/admin-session.service';
import { UnauthorizedException } from '@nestjs/common';
import { AuthAdminGuard } from './jwt-auth-admin.guard';

function context(headers: Record<string, string>) {
  const req: { headers: Record<string, string>; user?: unknown } = { headers };
  return {
    ctx: {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as never,
    req,
  };
}

const reflectorReturning = (isPublic: boolean) =>
  ({ getAllAndOverride: jest.fn().mockReturnValue(isPublic) }) as never;

describe('AuthAdminGuard', () => {
  const activeAdmin = {
    _id: '507f1f77bcf86cd799439011',
    email: 'current@gogocash.co',
    username: 'current-admin',
    role: 'support',
    session_version: 3,
  };
  const connection = (admin: unknown = activeAdmin) => ({
    collection: jest.fn().mockReturnValue({
      findOne: jest.fn().mockResolvedValue(admin),
    }),
  });

  it('allows a @Public route through without any token', async () => {
    const jwt = { verify: jest.fn() } as never;
    const db = connection();
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(true),
      db as never,
    );
    const { ctx } = context({});
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(db.collection).not.toHaveBeenCalled();
  });

  it('rejects a protected route with no bearer token', async () => {
    const jwt = { verify: jest.fn() } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      connection() as never,
    );
    const { ctx } = context({});
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('uses the current database role instead of stale token privileges', async () => {
    const claims = {
      sub: activeAdmin._id,
      email: 'old@gogocash.co',
      role: 'superadmin',
      session_version: 3,
    };
    const jwt = { verify: jest.fn().mockReturnValue(claims) } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      connection() as never,
    );
    const { ctx, req } = context({ authorization: 'Bearer good.token' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toEqual({
      ...claims,
      sub: activeAdmin._id,
      email: activeAdmin.email,
      username: activeAdmin.username,
      role: 'support',
      session_version: 3,
    });
  });

  it('rejects a JWT from an earlier credential generation', async () => {
    const jwt = {
      verify: jest.fn().mockReturnValue({
        sub: activeAdmin._id,
        role: 'support',
        session_version: 2,
      }),
    } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      connection() as never,
    );
    const { ctx } = context({ authorization: 'Bearer stale.token' });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('maps missing legacy token and database generations to zero', async () => {
    const legacyAdmin = {
      _id: activeAdmin._id,
      email: activeAdmin.email,
      username: activeAdmin.username,
      role: activeAdmin.role,
    };
    const claims = { sub: activeAdmin._id, role: 'support' };
    const guard = new AuthAdminGuard(
      { verify: jest.fn().mockReturnValue(claims) } as never,
      reflectorReturning(false),
      connection(legacyAdmin) as never,
    );
    const { ctx, req } = context({ authorization: 'Bearer legacy.token' });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toEqual(
      expect.objectContaining({ session_version: 0, role: 'support' }),
    );
  });

  it('rejects a valid token after its admin account is deleted', async () => {
    const jwt = {
      verify: jest.fn().mockReturnValue({
        sub: activeAdmin._id,
        role: 'superadmin',
        session_version: 3,
      }),
    } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      connection(null) as never,
    );
    const { ctx } = context({ authorization: 'Bearer revoked.token' });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a protected route when token verification throws', async () => {
    const jwt = {
      verify: jest.fn(() => {
        throw new Error('jwt expired');
      }),
    } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      connection() as never,
    );
    const { ctx } = context({ authorization: 'Bearer bad.token' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

/**
 * The refresh token and the access token are signed with the SAME
 * JWT_ADMIN_SECRET and carry the same subject and session_version — only `typ`
 * separates them. AdminSessionService enforces that boundary in one direction
 * (an access token cannot be redeemed at /admin/session/refresh); this enforces
 * the other, which is the direction that actually grants access.
 *
 * Without it, `Authorization: Bearer <refresh>` authorizes every admin route
 * for the refresh token's 7-30 DAY life, and the 15-minute access-token
 * boundary the session design exists to create is worth nothing.
 */
describe('AuthAdminGuard rejects refresh tokens presented as access tokens', () => {
  const SECRET = 'test-only-admin-secret-not-a-real-credential';
  const ADMIN_ID = '507f1f77bcf86cd799439011';

  const harness = () => {
    const jwt = new JwtService({});
    const connection = {
      collection: () => ({
        findOne: () =>
          Promise.resolve({
            _id: new Types.ObjectId(ADMIN_ID),
            email: 'root@example.test',
            role: 'superadmin',
            session_version: 0,
          }),
      }),
    };
    const guard = new AuthAdminGuard(
      jwt,
      { getAllAndOverride: () => false } as never,
      connection as never,
    );
    return { guard, jwt };
  };

  const contextFor = (token: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    }) as never;

  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = SECRET;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previous;
  });

  it('refuses a genuine refresh token', async () => {
    const { guard, jwt } = harness();
    // Minted the same way AdminSessionService.issueTokens does, so this cannot
    // pass by testing a hand-rolled shape the real issuer never produces.
    const refresh = jwt.sign(
      {
        sub: ADMIN_ID,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_version: 0,
        jti: 'abc',
      },
      { secret: SECRET, expiresIn: '30d' },
    );

    await expect(guard.canActivate(contextFor(refresh))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('still accepts an untyped token, so today’s login tokens keep working', async () => {
    const { guard, jwt } = harness();
    const legacy = jwt.sign(
      { sub: ADMIN_ID, session_version: 0 },
      { secret: SECRET, expiresIn: '7d' },
    );

    await expect(guard.canActivate(contextFor(legacy))).resolves.toBe(true);
  });
});
