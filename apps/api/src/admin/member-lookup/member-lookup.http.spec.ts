import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';

import { ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE } from '@gogocash/contracts';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MemberLookupController } from './member-lookup.controller';
import { MemberLookupService } from './member-lookup.service';

/**
 * #4363 (BE-05): GET /admin/members/lookup on the wire. The REAL controller,
 * lookup service, AdminScopeService, RolesGuard and RateLimitGuard, behind the
 * REAL global ValidationPipe and SanitisedExceptionFilter. Only the models and
 * the sign-in are stood in, and the sign-in puts `role` and `scope` on
 * req.user as AuthAdminGuard does, so a controller that drops the request
 * reads as HQ and fails the Vietnam test.
 */
const PATH = '/admin/members/lookup';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const SOMCHAI_ID = '665f0c0ffee00000000000a1';
const SOMCHAI_DOC = {
  _id: new Types.ObjectId(SOMCHAI_ID),
  username: 'somchai.k',
  disabled: false,
  wallet_frozen: false,
};

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

/** Signed in as AuthAdminGuard leaves it: the stored id, role and scope. */
const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const country = header(req, 'x-test-country');
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      email: 'ops@gogocash.co',
      username: 'Support One',
      role: header(req, 'x-test-role') ?? 'support',
      scope: country
        ? { kind: 'country', countryCodes: [country] }
        : { kind: 'hq' },
    };
    return true;
  },
};

async function makeApp() {
  const rows: { value: Record<string, unknown>[] } = { value: [] };
  const filters: unknown[] = [];
  const userModel = {
    find: jest.fn((filter: unknown) => {
      filters.push(filter);
      const query = {
        select: () => query,
        limit: () => query,
        maxTimeMS: () => query,
        lean: () => query,
        exec: async () => rows.value,
      };
      return query;
    }),
  };
  // admin_regions behind AdminScopeService: the boot seed and listRegions.
  // No rows are stored, so listRegions answers SEA.
  const adminRegionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
    })),
  };
  const appendRead = jest.fn().mockResolvedValue(undefined);
  const moduleRef = await Test.createTestingModule({
    controllers: [MemberLookupController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      MemberLookupService,
      AdminScopeService,
      ADMIN_SCOPE_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(userModel as never),
      },
      { provide: getModelToken(AdminRegion.name), useValue: adminRegionModel },
      {
        provide: getModelToken(UserAdmin.name),
        useValue: { findById: jest.fn() },
      },
      { provide: AdminActivityService, useValue: { appendRead } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, rows, filters, userModel, appendRead };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  // A local shell may set either; the budgets below assume neither.
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.CF_EDGE_SECRET;
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
});

afterAll(() => {
  for (const spy of logSpies) spy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function get(h: Harness, query: string, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(`${PATH}${query}`);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

describe('GET /admin/members/lookup on the wire (#4363)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });
  beforeEach(() => {
    h.rows.value = [];
    h.filters.length = 0;
    h.userModel.find.mockClear();
    h.appendRead.mockClear();
  });

  it('gives a support admin one member in the contract shape, from the trimmed search, and logs it once', async () => {
    h.rows.value = [SOMCHAI_DOC];
    const response = await get(h, '?q=%20somchai%40example.com%20');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      member: {
        userId: SOMCHAI_ID,
        name: { displayName: 'somchai.k', source: 'username' },
        status: 'active',
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: 'email',
      },
      ambiguous: false,
    });
    expect(h.filters).toEqual([
      { email: { $in: ['somchai@example.com'] }, anonymized_at: null },
    ]);
    expect(h.appendRead).toHaveBeenCalledTimes(1);
    expect(h.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'member.lookup_viewed',
        entity_id: SOMCHAI_ID,
      }),
    );
  });

  it("holds a Vietnam admin's search to Vietnam: the scope is the signed-in admin's own", async () => {
    const response = await get(h, '?q=somchai%40example.com', {
      'x-test-country': 'VN',
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ member: null, ambiguous: false });
    expect(h.filters).toEqual([
      {
        email: { $in: ['somchai@example.com'] },
        anonymized_at: null,
        market: { $in: ['VN'] },
      },
    ]);
  });

  it.each([
    ['a missing q', ''],
    ['a blank q', '?q=%20%20%20'],
    ['a q over 254 characters', `?q=${'a'.repeat(255)}`],
    ['a repeated q', '?q=a%40b.co&q=c%40d.co'],
  ])(
    'answers %s with 400 and the one contract message, before any read',
    async (_label, query) => {
      const response = await get(h, query);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        statusCode: 400,
        message: ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
        timestamp: expect.any(String),
        path: expect.any(String),
      });
      expect(response.body.path).toMatch(
        /^\/admin\/members\/lookup(\?q=\[redacted\](&q=\[redacted\])?)?$/,
      );
      expect(h.userModel.find).not.toHaveBeenCalled();
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );

  it('refuses any other key with 400 before any read', async () => {
    const response = await get(h, '?q=somchai%40example.com&limit=5');
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('property limit should not exist');
    expect(h.userModel.find).not.toHaveBeenCalled();
  });

  it('counts the 254 characters after trimming, as the admin mock does', async () => {
    const response = await get(h, `?q=%20${'a'.repeat(254)}%20`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ member: null, ambiguous: false });
    // Not an ID, an email or a phone number: nothing is read; the lookup is still logged.
    expect(h.userModel.find).not.toHaveBeenCalled();
    expect(h.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ result_count: 0, query_len: 254 }),
      }),
    );
  });

  it("refuses a viewer with 403 in RolesGuard's words, before any read or log", async () => {
    const response = await get(h, '?q=somchai%40example.com', {
      'x-test-role': 'viewer',
    });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      statusCode: 403,
      message: FORBIDDEN,
      timestamp: expect.any(String),
      path: expect.any(String),
    });
    expect(h.userModel.find).not.toHaveBeenCalled();
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('refuses a custom role at RolesGuard with the same words', async () => {
    const viewer = await get(h, '?q=somchai%40example.com', {
      'x-test-role': 'viewer',
    });
    const custom = await get(h, '?q=somchai%40example.com', {
      'x-test-role': 'ops_custom',
    });
    expect(custom.status).toBe(403);
    expect(custom.body.message).toBe(FORBIDDEN);
    expect(custom.body.message).toBe(viewer.body.message);
    expect(h.userModel.find).not.toHaveBeenCalled();
  });

  it('never writes the search to a log line', async () => {
    for (const spy of logSpies) spy.mockClear();
    await get(h, '?q=somchai%40example.com&limit=5');
    await get(h, '?q=somchai%40example.com', { 'x-test-role': 'viewer' });
    await get(h, '?q=%2B66%2089-876-5432');
    const logged = JSON.stringify(logSpies.map((spy) => spy.mock.calls));
    expect(logged).toContain('[redacted]');
    expect(logged).not.toContain('somchai');
    expect(logged).not.toContain('898765432');
    expect(logged).not.toContain('89-876');
  });
});

describe('GET /admin/members/lookup rate limit (#4363)', () => {
  // Its own app, so its own Reflector and in-memory budget.
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('allows 30 lookups a minute per admin; the 31st is 429 in the principal bucket, and another admin at the same address goes on', async () => {
    const as = (sub: string) =>
      get(h, '?q=somchai%40example.com', {
        'CF-Connecting-IP': '203.0.113.40',
        'x-test-sub': sub,
      });
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      const response = await as('rate-a');
      expect({ attempt, status: response.status }).toEqual({
        attempt,
        status: 200,
      });
    }
    const blocked = await as('rate-a');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({
      statusCode: 429,
      message:
        "You're making requests too quickly. Please wait a moment and try again.",
      code: 'RATE_LIMITED',
      retry_after_seconds: expect.any(Number),
      bucket: 'principal',
      timestamp: expect.any(String),
      path: expect.any(String),
    });
    expect(h.userModel.find).toHaveBeenCalledTimes(30);
    expect((await as('rate-b')).status).toBe(200);
  });
});
