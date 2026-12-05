import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import http, { type Server } from 'http';
import { Types } from 'mongoose';
import type { AddressInfo, Socket } from 'net';
import request from 'supertest';

import {
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_PATH,
} from '@gogocash/contracts';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminLookupController } from './admin-lookup.controller';
import { ADMIN_LOOKUP_PORT_PROVIDER } from './admin-lookup.mongo.adapter';
import { AdminLookupService } from './admin-lookup.service';

/**
 * #5796 slice 2: POST /admin/lookup on the wire. The REAL controller, lookup
 * service, AdminScopeService, RolesGuard and RateLimitGuard, behind the REAL
 * global ValidationPipe and SanitisedExceptionFilter. Only the models and
 * the sign-in are stood in; the sign-in puts `role`, `permissions` and
 * `scope` on req.user as AuthAdminGuard does, so a controller that drops the
 * request reads as head office and fails the Vietnam test.
 */
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const SOMCHAI_ID = '665f0c0ffee00000000000a1';
const SOMCHAI_DOC = {
  _id: new Types.ObjectId(SOMCHAI_ID),
  username: 'somchai.k',
  email: 'somchai@example.com',
  mobile: '+66812345678',
  market: 'TH',
  disabled: false,
};
const PAYOUT_ID = '665f0c0ffee00000000000d1';
const PAYOUT_DOC = {
  _id: new Types.ObjectId(PAYOUT_ID),
  user_id: new Types.ObjectId(SOMCHAI_ID),
  status: 'pending',
  market: 'TH',
  createdAt: new Date('2026-11-04T03:00:00.000Z'),
};
const ALL_FOUR = 'conversion:view,users:view,withdraw:view,brands:view';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

/** Signed in as AuthAdminGuard leaves it: the stored id, role, permissions and scope. */
const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const country = header(req, 'x-test-country');
    const permissions = header(req, 'x-test-permissions');
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      email: 'ops@gogocash.co',
      username: 'Support One',
      role: header(req, 'x-test-role') ?? 'support',
      ...(permissions ? { permissions: permissions.split(',') } : {}),
      scope:
        country === 'none'
          ? { kind: 'country', countryCodes: [] }
          : country
            ? { kind: 'country', countryCodes: [country] }
            : { kind: 'hq' },
    };
    return true;
  },
};

type Rows = {
  value: Record<string, unknown>[];
  /** When set, the read waits for it, so a test can drop the client mid-lookup. */
  gate?: Promise<void>;
};

function fakeModel(rows: Rows) {
  const filters: unknown[] = [];
  const model = {
    find: jest.fn((filter: unknown) => {
      filters.push(filter);
      const query = {
        select: () => query,
        sort: () => query,
        limit: () => query,
        maxTimeMS: () => query,
        hint: () => query,
        lean: () => query,
        exec: async () => {
          await rows.gate;
          return rows.value;
        },
      };
      return query;
    }),
  };
  return { model, filters };
}

async function makeApp() {
  const users: Rows = { value: [] };
  const withdraws = { value: [] as Record<string, unknown>[] };
  const empty = { value: [] as Record<string, unknown>[] };
  const userModel = fakeModel(users);
  const conversionModel = fakeModel(empty);
  const withdrawModel = fakeModel(withdraws);
  const claimModel = fakeModel(empty);
  // admin_regions behind AdminScopeService: the boot seed and listRegions.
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
    controllers: [AdminLookupController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      AdminLookupService,
      // #6402 Part 6: the real adapter, over the stand-in models below.
      ADMIN_LOOKUP_PORT_PROVIDER,
      AdminScopeService,
      ADMIN_SCOPE_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: userModel.model },
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(userModel.model as never),
      },
      {
        provide: getModelToken(Conversion.name),
        useValue: conversionModel.model,
      },
      { provide: getModelToken(Withdraw.name), useValue: withdrawModel.model },
      { provide: getModelToken(MissionOrder.name), useValue: claimModel.model },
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
  const reads = () =>
    userModel.model.find.mock.calls.length +
    conversionModel.model.find.mock.calls.length +
    withdrawModel.model.find.mock.calls.length +
    claimModel.model.find.mock.calls.length;
  return {
    app,
    users,
    withdraws,
    userFilters: userModel.filters,
    userModel: userModel.model,
    reads,
    appendRead,
    reset() {
      users.value = [];
      users.gate = undefined;
      withdraws.value = [];
      userModel.filters.length = 0;
      for (const m of [userModel, conversionModel, withdrawModel, claimModel]) {
        m.model.find.mockClear();
        m.filters.length = 0;
      }
      appendRead.mockClear();
    },
  };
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

async function waitFor(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !done(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(done()).toBe(true);
}

/** Lets the controller run on past the read (its awaits, then the reply). */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

function post(h: Harness, body: unknown, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).post(ADMIN_V2_LOOKUP_PATH);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call.send(body as object);
}

describe('POST /admin/lookup on the wire (#5796)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });
  beforeEach(() => h.reset());

  it('answers 200 in the contract shape from the trimmed search, masked, and logs it once without the search', async () => {
    h.users.value = [SOMCHAI_DOC];
    const response = await post(h, { q: '  somchai@ex  ' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      members: [
        {
          userId: SOMCHAI_ID,
          name: { displayName: 'somchai.k', source: 'username' },
          maskedEmail: 's***@example.com',
          maskedPhone: '***5678',
          market: 'TH',
          status: 'active',
          matchedBy: 'email',
        },
      ],
      membersMore: false,
      records: [],
      recordsMore: false,
      orderNumbersUnavailable: false,
    });
    expect(h.userFilters[0]).toEqual({
      $or: [{ email: { $regex: '^somchai@ex' } }],
      anonymized_at: null,
    });
    expect(h.appendRead).toHaveBeenCalledTimes(1);
    const entry = h.appendRead.mock.calls[0][0];
    expect(entry).toEqual(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: 'admin_lookup.viewed',
        entity_type: 'admin_lookup',
        metadata: {
          result_count: 1,
          query_kind: 'email',
          // "somchai@ex", the trimmed search.
          query_len: 10,
          subject_ids: [SOMCHAI_ID],
        },
      }),
    );
    expect(JSON.stringify(entry)).not.toContain('somchai@');
  });

  it("names a record's member in the log, and counts every result", async () => {
    h.withdraws.value = [PAYOUT_DOC];
    const response = await post(h, { q: PAYOUT_ID });
    expect(response.status).toBe(200);
    expect(response.body.records).toEqual([
      expect.objectContaining({ kind: 'payout', id: PAYOUT_ID }),
    ]);
    expect(h.appendRead.mock.calls[0][0].metadata).toEqual(
      expect.objectContaining({
        result_count: 1,
        query_kind: 'objectid',
        subject_ids: [SOMCHAI_ID],
      }),
    );
  });

  it("holds a Vietnam admin's lookup to Vietnam: the scope is the signed-in admin's own", async () => {
    const response = await post(
      h,
      { q: 'somchai' },
      { 'x-test-country': 'VN' },
    );
    expect(response.status).toBe(200);
    expect(response.body.members).toEqual([]);
    expect(h.userFilters[0]).toMatchObject({ market: { $in: ['VN'] } });
  });

  it('reads nothing for an assignment with no country, and still logs the lookup', async () => {
    const response = await post(
      h,
      { q: 'somchai' },
      { 'x-test-country': 'none' },
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      members: [],
      membersMore: false,
      records: [],
      recordsMore: false,
      orderNumbersUnavailable: false,
    });
    expect(h.reads()).toBe(0);
    expect(h.appendRead).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a missing q', {}],
    ['a blank q', { q: '    ' }],
    ['a two-character q', { q: ' ab ' }],
    ['a q over 120 characters', { q: 'a'.repeat(121) }],
    ['an array q', { q: ['somchai'] }],
    ['a number q', { q: 12345 }],
    ['a control character', { q: 'som\u0007chai' }],
  ])(
    'answers %s with 400 and the one contract message, before any read or log',
    async (_label, body) => {
      const response = await post(h, body);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        statusCode: 400,
        message: ADMIN_V2_LOOKUP_INVALID_MESSAGE,
        timestamp: expect.any(String),
        path: ADMIN_V2_LOOKUP_PATH,
      });
      expect(h.reads()).toBe(0);
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );

  it('counts the 120 characters after trimming, so spaces around a full search are not refused', async () => {
    const response = await post(h, { q: `  ${'z'.repeat(120)}  ` });
    expect(response.status).toBe(200);
    expect(h.appendRead.mock.calls[0][0].metadata).toEqual(
      expect.objectContaining({ query_len: 120 }),
    );
  });

  it('refuses any other key with 400 before any read', async () => {
    const response = await post(h, { q: 'somchai', limit: 50 });
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('property limit should not exist');
    expect(h.reads()).toBe(0);
  });

  it('has no GET twin that would put the search in the address', async () => {
    const response = await request(h.app.getHttpServer()).get(
      `${ADMIN_V2_LOOKUP_PATH}?q=somchai%40example.com`,
    );
    expect(response.status).toBe(404);
    expect(h.reads()).toBe(0);
  });

  it.each(['superadmin', 'approver', 'support', 'viewer', 'accountant'])(
    'admits the built-in %s',
    async (role) => {
      const response = await post(h, { q: 'somchai' }, { 'x-test-role': role });
      expect(response.status).toBe(200);
      expect(h.appendRead).toHaveBeenCalledTimes(1);
    },
  );

  it('admits a custom role holding all four read permissions', async () => {
    const response = await post(
      h,
      { q: 'somchai' },
      { 'x-test-role': 'ops_custom', 'x-test-permissions': ALL_FOUR },
    );
    expect(response.status).toBe(200);
  });

  it.each([
    'conversion:view,users:view,withdraw:view',
    'users:view,withdraw:view,brands:view',
    'conversion:view,withdraw:view,brands:view',
    'conversion:view,users:view,brands:view',
  ])(
    "refuses a custom role holding only %s, in RolesGuard's words, before any read or log",
    async (permissions) => {
      const response = await post(
        h,
        { q: 'somchai' },
        { 'x-test-role': 'ops_custom', 'x-test-permissions': permissions },
      );
      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: ADMIN_V2_LOOKUP_PATH,
      });
      expect(h.reads()).toBe(0);
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );

  it('fails the lookup when the access-log write fails, and answers no member', async () => {
    h.users.value = [SOMCHAI_DOC];
    h.appendRead.mockRejectedValueOnce(new Error('activity write failed'));
    const response = await post(h, { q: 'somchai' });
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain(SOMCHAI_ID);
  });

  describe('a lookup the admin typed past (#6128)', () => {
    function hold(): { gate: Promise<void>; release: () => void } {
      let release = () => undefined as void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { gate, release };
    }

    it('logs the members of a lookup that is delivered, after a slow read', async () => {
      h.users.value = [SOMCHAI_DOC];
      const read = hold();
      h.users.gate = read.gate;
      const pending = post(h, { q: 'somchai' }).then((r) => r);
      await waitFor(() => h.userModel.find.mock.calls.length > 0);
      read.release();
      const response = await pending;
      expect(response.status).toBe(200);
      expect(response.body.members).toEqual([
        expect.objectContaining({ userId: SOMCHAI_ID }),
      ]);
      expect(h.appendRead).toHaveBeenCalledTimes(1);
      expect(h.appendRead.mock.calls[0][0].metadata.subject_ids).toEqual([
        SOMCHAI_ID,
      ]);
    });

    it('writes no viewed row naming members for a lookup whose client hung up before the answer', async () => {
      h.users.value = [SOMCHAI_DOC];
      const read = hold();
      h.users.gate = read.gate;
      const server = h.app.getHttpServer() as Server;
      if (!server.listening) {
        await new Promise<void>((resolve) =>
          server.listen(0, '127.0.0.1', resolve),
        );
      }
      const serverSocketClosed = new Promise<void>((resolve) => {
        server.once('connection', (socket: Socket) =>
          socket.once('close', () => resolve()),
        );
      });
      const { port } = server.address() as AddressInfo;
      const client = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: ADMIN_V2_LOOKUP_PATH,
        headers: { 'content-type': 'application/json' },
      });
      client.on('error', () => undefined);
      const delivered = jest.fn();
      client.on('response', delivered);
      client.end(JSON.stringify({ q: 'somchai' }));

      await waitFor(() => h.userModel.find.mock.calls.length > 0);
      // The palette aborts the fetch: the connection goes away mid-read.
      client.destroy();
      await serverSocketClosed;
      read.release();
      await settle();

      expect(delivered).not.toHaveBeenCalled();
      expect(h.appendRead).not.toHaveBeenCalled();
    });
  });

  it('never writes the search to a log line', async () => {
    for (const spy of logSpies) spy.mockClear();
    await post(h, { q: 'somchai@example.com', limit: 5 });
    await post(
      h,
      { q: 'somchai@example.com' },
      { 'x-test-role': 'ops_custom', 'x-test-permissions': 'users:view' },
    );
    await post(h, { q: '+66 89-876-5432' });
    h.appendRead.mockRejectedValueOnce(new Error('activity write failed'));
    await post(h, { q: 'somchai@example.com' });
    const logged = JSON.stringify(logSpies.map((spy) => spy.mock.calls));
    expect(logged).not.toContain('somchai');
    expect(logged).not.toContain('898765432');
    expect(logged).not.toContain('89-876');
  });
});

describe('POST /admin/lookup rate limit (#5796)', () => {
  // Its own app, so its own Reflector and in-memory budget.
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('allows 60 lookups a minute per admin; the 61st is 429 in the principal bucket, and another admin at the same address goes on', async () => {
    const as = (sub: string) =>
      post(
        h,
        { q: 'somchai' },
        { 'CF-Connecting-IP': '203.0.113.41', 'x-test-sub': sub },
      );
    for (let attempt = 1; attempt <= 60; attempt += 1) {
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
      path: ADMIN_V2_LOOKUP_PATH,
    });
    expect(h.userModel.find).toHaveBeenCalledTimes(60);
    expect((await as('rate-b')).status).toBe(200);
  });
});
