import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Patch,
  Post,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ADMIN_ACCESS_TOKEN_TYPE } from './session/admin-session.service';
import {
  ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITES_DISABLED_CODE,
  AuthAdminGuard,
} from './jwt-auth-admin.guard';
import {
  ADMIN_MCP_SESSION_FLAG,
  ADMIN_MCP_SESSION_GENERATION_FLAG,
  ADMIN_MCP_WRITES_FLAG,
} from './session/admin-mcp-session';
import { AdminMcpWrite } from './admin-mcp-write';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { ADMIN_MCP_ACTION_OFF_CODE } from './payout-mcp-gate/admin-mcp-sensitive-gate';
import {
  ADMIN_MCP_CATALOG_ROUTES,
  adminMcpRouteKey,
} from './admin-mcp-route-catalog';
import { MongoAdminGuardAccountsAdapter } from './user-admin/admin-guard-accounts.mongo.adapter';

const WORKER_CATALOG = join(
  __dirname,
  '../../../../packages/admin-mcp/src/route-catalog.ts',
);

/** The Worker's entries, read from its source: `r(id, method, path, kind, section, summary[, action])`. */
function workerEntries(): string[] {
  const source = readFileSync(WORKER_CATALOG, 'utf8');
  const entry =
    /\br\(\s*"[a-z0-9_]+",\s*"(GET|POST|PUT|PATCH|DELETE)",\s*"([^"]+)",\s*"(\w+)",\s*"[^"]*",\s*"[^"]*"(?:,\s*"([a-z0-9_]+)")?\s*\)/g;
  const out: string[] = [];
  for (const match of source.matchAll(entry)) {
    out.push(`${match[1]} ${match[2]} ${match[3]} ${match[4] ?? '-'}`);
  }
  return out.sort();
}

@Controller('admin')
class FakeCatalogController {
  @Get('flash-sales')
  list() {}

  @Post('flash-sales')
  create() {}

  @Delete('flash-sales/:id')
  remove() {}

  @Get('not-in-catalog')
  other() {}

  @AdminMcpWrite()
  @Patch('update-fee-rate/:id')
  updateFeeRate() {}
}

@Controller()
class FakeRootController {
  @Patch('withdraw/:id/approve')
  approve() {}
}

describe('Admin MCP route catalog (API side)', () => {
  it('lists exactly the Worker catalog: same methods, paths, kinds and actions', () => {
    const api = ADMIN_MCP_CATALOG_ROUTES.map(
      (route) =>
        `${route.method} ${route.path} ${route.kind} ${route.action ?? '-'}`,
    ).sort();
    const worker = workerEntries();
    expect(worker.length).toBeGreaterThan(300);
    expect(api).toEqual(worker);
  });

  it('has no duplicates, GET-only reads, and an action on every sensitive route', () => {
    const keys = new Set<string>();
    for (const route of ADMIN_MCP_CATALOG_ROUTES) {
      const key = `${route.method} ${route.path}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
      if (route.kind === 'read') expect(route.method).toBe('GET');
      expect(route.action !== null).toBe(
        route.kind !== 'read' && route.kind !== 'write',
      );
    }
  });

  it('files the money-approval and admin-access routes as sensitive', () => {
    const kindOf = (method: string, path: string) =>
      ADMIN_MCP_CATALOG_ROUTES.find(
        (route) => route.method === method && route.path === path,
      )?.kind;
    expect(kindOf('PATCH', '/withdraw/:id/approve')).toBe('money');
    expect(kindOf('PATCH', '/withdraw/:id/mark-paid')).toBe('money');
    expect(kindOf('PATCH', '/admin/update-request-withdraw')).toBe('money');
    expect(kindOf('POST', '/admin/wallets/:userId/adjust')).toBe('money');
    expect(kindOf('PATCH', '/admin/update-fee-rate/:id')).toBe('money');
    expect(kindOf('POST', '/admin/invite')).toBe('access');
    expect(kindOf('PUT', '/admin/roles/:id')).toBe('access');
    expect(kindOf('POST', '/admin/notification-campaigns/:id/send')).toBe(
      'outreach',
    );
    expect(kindOf('POST', '/withdraw/delete-user-data')).toBeUndefined();
  });

  it("keeps reads that can single out one member's score or cashback out", () => {
    const listed = new Set(
      ADMIN_MCP_CATALOG_ROUTES.map((route) => `${route.method} ${route.path}`),
    );
    for (const key of [
      'GET /admin/credit-scores',
      'GET /admin/credit-scores/summary',
      'GET /admin/:id',
      'GET /admin/list-mycashback-users',
      'GET /admin/get-mycashback-user/:id',
    ]) {
      expect(listed.has(key)).toBe(false);
    }
  });

  it('reads the registered route from Nest metadata, not the URL', () => {
    const ctx = (cls: unknown, handler: unknown) =>
      ({ getClass: () => cls, getHandler: () => handler }) as never;
    expect(
      adminMcpRouteKey(
        ctx(FakeCatalogController, FakeCatalogController.prototype.remove),
      ),
    ).toBe('DELETE /admin/flash-sales/:id');
    expect(
      adminMcpRouteKey(
        ctx(FakeRootController, FakeRootController.prototype.approve),
      ),
    ).toBe('PATCH /withdraw/:id/approve');
    expect(adminMcpRouteKey(ctx('class', 'handler'))).toBeNull();
  });
});

describe('AuthAdminGuard with the MCP route catalog', () => {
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

  const guard = (channel: 'web' | 'mcp') =>
    new AuthAdminGuard(
      {
        verify: jest.fn().mockReturnValue({
          sub: ADMIN_ID,
          typ: ADMIN_ACCESS_TOKEN_TYPE,
          session_channel: channel,
          session_version: 0,
          ...(channel === 'mcp'
            ? { session_generation: 'test-mcp-generation-1' }
            : {}),
        }),
      } as never,
      new Reflector(),
      new MongoAdminGuardAccountsAdapter(connection as never),
    );

  const call = (
    method: string,
    cls: unknown,
    handler: unknown,
  ): ReturnType<AuthAdminGuard['canActivate']> => {
    const req = { headers: { authorization: 'Bearer token' }, method };
    return guard('mcp').canActivate({
      switchToHttp: () => ({ getRequest: () => req }),
      getClass: () => cls,
      getHandler: () => handler,
    } as never);
  };

  const refusal = async (promise: Promise<unknown>) => {
    let caught: unknown;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    return (caught as ForbiddenException).getResponse() as { code?: string };
  };

  const flags = [
    ADMIN_MCP_SESSION_FLAG,
    ADMIN_MCP_SESSION_GENERATION_FLAG,
    ADMIN_MCP_WRITES_FLAG,
    'RAILWAY_ENVIRONMENT_NAME',
    'CLOUDFLARE_APPLICATION_ID',
    'ADMIN_MCP_ACTION_WITHDRAW_APPROVE',
    'ADMIN_MCP_ACTION_FEE_RATE_UPDATE',
  ] as const;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const flag of flags) saved.set(flag, process.env[flag]);
    process.env[ADMIN_MCP_SESSION_FLAG] = 'true';
    process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = 'test-mcp-generation-1';
    process.env[ADMIN_MCP_WRITES_FLAG] = 'false';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'preview';
    delete process.env.CLOUDFLARE_APPLICATION_ID;
    process.env.ADMIN_MCP_ACTION_WITHDRAW_APPROVE = 'false';
    process.env.ADMIN_MCP_ACTION_FEE_RATE_UPDATE = 'false';
  });

  afterEach(() => {
    for (const flag of flags) {
      const value = saved.get(flag);
      if (value === undefined) delete process.env[flag];
      else process.env[flag] = value;
    }
  });

  it('serves an undecorated catalog read to an MCP session', async () => {
    await expect(
      call('GET', FakeCatalogController, FakeCatalogController.prototype.list),
    ).resolves.toBe(true);
  });

  it('still refuses an undecorated read outside the catalog', async () => {
    const response = await refusal(
      call('GET', FakeCatalogController, FakeCatalogController.prototype.other),
    );
    expect(response.code).toBe(ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE);
  });

  it('opens a catalog write only with the writes switch', async () => {
    const closed = await refusal(
      call(
        'POST',
        FakeCatalogController,
        FakeCatalogController.prototype.create,
      ),
    );
    expect(closed.code).toBe(ADMIN_MCP_WRITES_DISABLED_CODE);

    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    await expect(
      call(
        'DELETE',
        FakeCatalogController,
        FakeCatalogController.prototype.remove,
      ),
    ).resolves.toBe(true);
  });

  it('refuses a catalog-only write outside preview and staging', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    for (const deployment of ['production', undefined]) {
      if (deployment) process.env.RAILWAY_ENVIRONMENT_NAME = deployment;
      else delete process.env.RAILWAY_ENVIRONMENT_NAME;
      const response = await refusal(
        call(
          'POST',
          FakeCatalogController,
          FakeCatalogController.prototype.create,
        ),
      );
      expect(response.code).toBe(ADMIN_MCP_WRITES_DISABLED_CODE);
    }
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
    await expect(
      call(
        'POST',
        FakeCatalogController,
        FakeCatalogController.prototype.create,
      ),
    ).resolves.toBe(true);
  });

  it('keeps money routes closed while their own switch is off, even with the writes switch and an @AdminMcpWrite', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    for (const [cls, handler] of [
      [FakeCatalogController, FakeCatalogController.prototype.updateFeeRate],
      [FakeRootController, FakeRootController.prototype.approve],
    ] as const) {
      const response = await refusal(call('PATCH', cls, handler));
      expect(response.code).toBe(ADMIN_MCP_ACTION_OFF_CODE);
    }
  });

  it('keeps the action-off code through the response filter', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    let caught: unknown;
    try {
      await call(
        'PATCH',
        FakeRootController,
        FakeRootController.prototype.approve,
      );
    } catch (error) {
      caught = error;
    }
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    new SanitisedExceptionFilter().catch(caught, {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'PATCH', url: '/withdraw/x/approve' }),
      }),
    } as never);
    expect(status).toHaveBeenCalledWith(403);
    expect(json.mock.calls[0][0].code).toBe(ADMIN_MCP_ACTION_OFF_CODE);
  });

  it('never changes what a web session may do', async () => {
    const web = guard('web');
    const req = { headers: { authorization: 'Bearer token' }, method: 'PATCH' };
    await expect(
      web.canActivate({
        switchToHttp: () => ({ getRequest: () => req }),
        getClass: () => FakeRootController,
        getHandler: () => FakeRootController.prototype.approve,
      } as never),
    ).resolves.toBe(true);
  });

  it('does not confuse an unrelated write with the catalog', async () => {
    process.env[ADMIN_MCP_WRITES_FLAG] = 'true';
    @Controller('admin')
    class Unlisted {
      @Post('not-in-catalog')
      act() {}
    }
    const response = await refusal(
      call('POST', Unlisted, Unlisted.prototype.act),
    );
    expect(response.code).toBe(ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE);
  });
});
