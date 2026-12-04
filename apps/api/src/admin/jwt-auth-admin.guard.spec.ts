import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_REFRESH_TOKEN_TYPE,
} from './session/admin-session.service';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import {
  ADMIN_READ_OPERATION_KEY,
  ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITES_DISABLED_CODE,
  ADMIN_WRITE_OPERATION_KEY,
  AuthAdminGuard,
} from './jwt-auth-admin.guard';
import {
  ADMIN_MCP_SESSION_FLAG,
  ADMIN_MCP_SESSION_GENERATION_FLAG,
  ADMIN_MCP_WRITES_FLAG,
} from './session/admin-mcp-session';
import { ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY } from './admin-mcp-write';
import { MongoAdminGuardAccountsAdapter } from './user-admin/admin-guard-accounts.mongo.adapter';

function context(headers: Record<string, string>, method = 'GET') {
  const req: {
    headers: Record<string, string>;
    method: string;
    user?: unknown;
  } = { headers, method };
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
      new MongoAdminGuardAccountsAdapter(db as never),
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
      new MongoAdminGuardAccountsAdapter(connection() as never),
    );
    const { ctx } = context({});
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('uses the current database role instead of stale token privileges', async () => {
    const claims = {
      sub: activeAdmin._id,
      typ: ADMIN_ACCESS_TOKEN_TYPE,
      session_channel: 'web',
      email: 'old@gogocash.co',
      role: 'superadmin',
      session_version: 3,
    };
    const jwt = { verify: jest.fn().mockReturnValue(claims) } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      new MongoAdminGuardAccountsAdapter(connection() as never),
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
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: 'web',
        role: 'support',
        session_version: 2,
      }),
    } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      new MongoAdminGuardAccountsAdapter(connection() as never),
    );
    const { ctx } = context({ authorization: 'Bearer stale.token' });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects an untyped legacy bearer before database hydration', async () => {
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
      new MongoAdminGuardAccountsAdapter(connection(legacyAdmin) as never),
    );
    const { ctx } = context({ authorization: 'Bearer legacy.token' });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a valid token after its admin account is deleted', async () => {
    const jwt = {
      verify: jest.fn().mockReturnValue({
        sub: activeAdmin._id,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: 'web',
        role: 'superadmin',
        session_version: 3,
      }),
    } as never;
    const guard = new AuthAdminGuard(
      jwt,
      reflectorReturning(false),
      new MongoAdminGuardAccountsAdapter(connection(null) as never),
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
      new MongoAdminGuardAccountsAdapter(connection() as never),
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
      new MongoAdminGuardAccountsAdapter(connection as never),
    );
    return { guard, jwt };
  };

  const contextFor = (token: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: `Bearer ${token}` },
          method: 'GET',
        }),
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

  it('rejects an untyped token because an old bearer states no channel', async () => {
    const { guard, jwt } = harness();
    const legacy = jwt.sign(
      { sub: ADMIN_ID, session_version: 0 },
      { secret: SECRET, expiresIn: '7d' },
    );

    await expect(guard.canActivate(contextFor(legacy))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe('AuthAdminGuard session-channel write gate', () => {
  const ADMIN_ID = '507f1f77bcf86cd799439011';
  const admin = {
    _id: new Types.ObjectId(ADMIN_ID),
    email: 'root@example.test',
    role: 'superadmin',
    session_version: 0,
  };
  const connection = {
    collection: jest.fn(() => ({
      findOne: jest.fn().mockResolvedValue(admin),
    })),
  };

  const build = (
    claims: Record<string, unknown>,
    metadata: {
      public?: boolean;
      readOperation?: boolean;
      writeOperation?: boolean;
      mcpWrite?: boolean;
      mcpRead?: boolean;
    } = {},
  ) => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => {
        if (key === ADMIN_READ_OPERATION_KEY) return metadata.readOperation;
        if (key === ADMIN_WRITE_OPERATION_KEY) return metadata.writeOperation;
        if (key === ADMIN_MCP_WRITE_KEY) return metadata.mcpWrite;
        if (key === ADMIN_MCP_READ_KEY) return metadata.mcpRead;
        return metadata.public ?? false;
      }),
    };
    return new AuthAdminGuard(
      { verify: jest.fn().mockReturnValue(claims) } as never,
      reflector as never,
      new MongoAdminGuardAccountsAdapter(connection as never),
    );
  };

  const claims = (channel: 'web' | 'mcp'): Record<string, unknown> => ({
    sub: ADMIN_ID,
    typ: ADMIN_ACCESS_TOKEN_TYPE,
    session_channel: channel,
    session_version: 0,
    ...(channel === 'mcp'
      ? { session_generation: 'test-mcp-generation-1' }
      : {}),
  });

  beforeEach(() => {
    process.env[ADMIN_MCP_SESSION_FLAG] = 'true';
    process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = 'test-mcp-generation-1';
  });

  afterEach(() => {
    delete process.env[ADMIN_MCP_SESSION_FLAG];
    delete process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
    delete process.env[ADMIN_MCP_WRITES_FLAG];
  });

  it('rejects typed access tokens with a missing or invalid channel', async () => {
    for (const session_channel of [undefined, 'browser', '', 1]) {
      const guard = build({
        sub: ADMIN_ID,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel,
        session_version: 0,
      });
      const { ctx } = context({ authorization: 'Bearer token' });
      await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
  });

  it('rejects a retired native-channel token even when every old native flag is set', async () => {
    // The native admin app is gone, and its session channel with it. Literal
    // names on purpose: the module that defined these flags no longer exists,
    // and a leftover value in an environment must not revive the channel.
    const retiredFlags = {
      ADMIN_NATIVE_SESSION_ENABLED: 'true',
      ADMIN_NATIVE_SESSION_GENERATION: 'retired-generation-1',
      ADMIN_NATIVE_WRITES_ENABLED: 'true',
      ADMIN_NATIVE_WRITE_CAPABILITIES: 'cashback.resolve',
    };
    Object.assign(process.env, retiredFlags);
    try {
      const guard = build({
        sub: ADMIN_ID,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: 'native',
        session_version: 0,
        session_generation: 'retired-generation-1',
      });
      for (const method of ['GET', 'POST']) {
        const { ctx, req } = context(
          { authorization: 'Bearer native' },
          method,
        );
        await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        expect(req.user).toBeUndefined();
      }
    } finally {
      for (const name of Object.keys(retiredFlags)) delete process.env[name];
    }
  });

  it('rejects unknown typed tokens instead of treating them as legacy', async () => {
    const guard = build({
      sub: ADMIN_ID,
      typ: 'future_admin_token',
      session_channel: 'web',
      session_version: 0,
    });
    const { ctx } = context({ authorization: 'Bearer token' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('allows web reads and mutations whatever the other channel flags say', async () => {
    const web = build(claims('web'));
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const { ctx, req } = context({ authorization: 'Bearer web' }, method);
      await expect(web.canActivate(ctx)).resolves.toBe(true);
      expect(req.user).toEqual(
        expect.objectContaining({ sub: ADMIN_ID, session_channel: 'web' }),
      );
    }
  });

  it('allows MCP reads and blocks MCP writes while the write flag is off', async () => {
    const mcp = build(claims('mcp'), { mcpRead: true });
    const get = context({ authorization: 'Bearer mcp' }, 'GET');
    await expect(mcp.canActivate(get.ctx)).resolves.toBe(true);

    const { ctx } = context({ authorization: 'Bearer mcp' }, 'PATCH');
    let caught: unknown;
    try {
      await mcp.canActivate(ctx);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).getResponse()).toEqual(
      expect.objectContaining({ code: ADMIN_MCP_WRITES_DISABLED_CODE }),
    );
  });

  it('refuses undecorated MCP reads even on GET', async () => {
    const mcp = build(claims('mcp'));
    const { ctx } = context({ authorization: 'Bearer mcp' }, 'GET');
    let caught: unknown;
    try {
      await mcp.canActivate(ctx);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).getResponse()).toEqual(
      expect.objectContaining({ code: ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE }),
    );
  });

  it('still refuses undecorated MCP writes when the write flag is on', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    const mcp = build(claims('mcp'));
    const { ctx } = context({ authorization: 'Bearer mcp' }, 'PATCH');
    let caught: unknown;
    try {
      await mcp.canActivate(ctx);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).getResponse()).toEqual(
      expect.objectContaining({ code: ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE }),
    );
  });

  it('allows an allowlisted MCP write when the write flag is on', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    const mcp = build(claims('mcp'), { mcpWrite: true });
    const { ctx } = context({ authorization: 'Bearer mcp' }, 'PATCH');
    await expect(mcp.canActivate(ctx)).resolves.toBe(true);
  });

  it.each([
    ['GET', {}],
    ['POST', { readOperation: true }],
    ['GET', { writeOperation: true }],
  ] as const)(
    'rejects an untyped legacy bearer for %s regardless of operation metadata',
    async (method, metadata) => {
      const guard = build({ sub: ADMIN_ID, session_version: 0 }, metadata);
      const { ctx } = context({ authorization: 'Bearer legacy' }, method);

      await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    },
  );

  it('blocks an MCP GET declared as a write while MCP writes are disabled', async () => {
    const guard = build(claims('mcp'), { mcpRead: true, writeOperation: true });
    const { ctx } = context({ authorization: 'Bearer mcp' }, 'GET');

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('lets semantic write metadata win over a conflicting read declaration', async () => {
    const guard = build(claims('mcp'), {
      mcpRead: true,
      readOperation: true,
      writeOperation: true,
    });
    const { ctx } = context({ authorization: 'Bearer mcp' }, 'GET');

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
