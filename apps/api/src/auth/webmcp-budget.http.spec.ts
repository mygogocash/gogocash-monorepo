import 'reflect-metadata';

import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { MissingOrdersController } from 'src/admin/missing-orders/missing-orders.controller';
import { MissingOrdersService } from 'src/admin/missing-orders/missing-orders.service';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  fakeMongoRateLimitStore,
  laterTickMemoryStore,
} from 'src/test-support/async-rate-limit-stores';
import { RateLimitGuard } from './rate-limit.guard';
import {
  MemoryRateLimitHitStore,
  type RateLimitHitStore,
  setSharedRateLimitStore,
} from './rate-limit.store';
import { WEBMCP_CALLS_PER_TOOL_PER_MINUTE } from './webmcp-budget.guard';

/**
 * #5706 L1: the browser agent's budget holds across tabs and page loads.
 * Each tab used to keep its own in-page budget, so three tabs sent 60 calls
 * to one route in a minute. The REAL missing-orders list (the
 * `list_missing_orders` tool's route), RolesGuard, WebMcpBudgetGuard and
 * RateLimitGuard, behind the REAL global pipe and filter; only the claims
 * service, the activity model and the sign-in are stood in. The sign-in puts
 * `sub`, `role` and the token's `session_channel` on req.user as
 * AuthAdminGuard does.
 */
const PATH = '/admin/missing-orders';
const CLIENT_IP = '203.0.113.41';
const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };
const BUDGET = WEBMCP_CALLS_PER_TOOL_PER_MINUTE;
/** The route's own `@RateLimit`, per client, shared by the page and the agent. */
const ROUTE_LIMIT = 60;

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      email: 'ops@gogocash.co',
      username: 'Support One',
      role: header(req, 'x-test-role') ?? 'viewer',
      session_channel: header(req, 'x-test-channel') ?? 'web',
    };
    return true;
  },
};

async function makeApp() {
  const claims = {
    findAll: jest.fn(async () => ({
      data: [{ id: 'claim-1', userId: '665f0c0ffee00000000000a1' }],
      meta: { page: 1, limit: 20, total: 1 },
    })),
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [MissingOrdersController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      AdminActivityService,
      ADMIN_ACTIVITY_PORT_PROVIDER,
      { provide: MissingOrdersService, useValue: claims },
      {
        provide: getModelToken(AdminActivityEvent.name),
        useValue: { create: jest.fn(async (doc: unknown) => doc) },
      },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, claims };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

/** One browser tab: the same admin, the same client address. */
function tab(h: Harness, headers: Record<string, string> = AGENT) {
  let call = request(h.app.getHttpServer())
    .get(PATH)
    .set('CF-Connecting-IP', CLIENT_IP);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

/** `calls` agent calls from each of `tabs` tabs, all sent at once. */
async function burst(
  apps: Harness[],
  tabs: number,
  calls: number,
  headers: Record<string, string> = AGENT,
) {
  const sent = Array.from({ length: tabs }, (_, t) =>
    Array.from({ length: calls }, () => tab(apps[t % apps.length], headers)),
  ).flat();
  return Promise.all(sent);
}

function statuses(responses: Array<{ status: number }>) {
  const counted: Record<number, number> = {};
  for (const { status } of responses) {
    counted[status] = (counted[status] ?? 0) + 1;
  }
  return counted;
}

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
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

describe('GET /admin/missing-orders: the WebMCP budget holds across tabs (#5706 L1)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeApp();
  });
  afterEach(async () => {
    await h?.app.close();
  });

  it(`lets three tabs sending ${BUDGET} calls each at once through ${BUDGET} times in all; the other ${BUDGET * 2} are 429 from the agent budget`, async () => {
    const responses = await burst([h], 3, BUDGET);

    expect(statuses(responses)).toEqual({ 200: BUDGET, 429: BUDGET * 2 });
    for (const refused of responses.filter((r) => r.status === 429)) {
      expect(refused.body).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'webmcp-admin',
      });
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    }
    expect(h.claims.findAll).toHaveBeenCalledTimes(BUDGET);
  });

  it('still refuses a tab opened after a page load in the same minute', async () => {
    await burst([h], 1, BUDGET);

    const reloaded = await tab(h);

    expect(reloaded.status).toBe(429);
    expect(reloaded.body.bucket).toBe('webmcp-admin');
  });

  it(`never touches the page: after the agent is refused, the page still gets the ${ROUTE_LIMIT - BUDGET} calls the shared limit has left`, async () => {
    const agent = await burst([h], 3, BUDGET);
    expect(statuses(agent)).toEqual({ 200: BUDGET, 429: BUDGET * 2 });

    // The route's own limit is 60 a minute per client, shared by the page
    // and the agent (#5706 S17). The refused agent calls spent none of it.
    const page = await burst([h], 1, ROUTE_LIMIT - BUDGET, {});
    expect(statuses(page)).toEqual({ 200: ROUTE_LIMIT - BUDGET });

    const sixtyFirst = await tab(h, {});
    expect(sixtyFirst.status).toBe(429);
    expect(sixtyFirst.body.bucket).not.toBe('webmcp-admin');
  });

  it("keeps another admin's agent on its own budget", async () => {
    await burst([h], 1, BUDGET);

    const other = await tab(h, { ...AGENT, 'x-test-sub': 'admin-2' });

    expect(other.status).toBe(200);
  });

  it('grants nothing: a custom role sending the header is refused before the budget, and spends none of it', async () => {
    const refused = await burst([h], 1, 5, {
      ...AGENT,
      'x-test-role': 'marketing_ops',
    });
    expect(statuses(refused)).toEqual({ 403: 5 });

    const allowed = await burst([h], 1, BUDGET);
    expect(statuses(allowed)).toEqual({ 200: BUDGET });
  });

  it('budgets a remote Admin MCP session that sends no header, from its signed channel (#5706 review r1 L2)', async () => {
    const mcp = { 'x-test-channel': 'mcp' };
    const responses = await burst([h], 3, BUDGET, mcp);

    expect(statuses(responses)).toEqual({ 200: BUDGET, 429: BUDGET * 2 });
    for (const refused of responses.filter((r) => r.status === 429)) {
      expect(refused.body.bucket).toBe('webmcp-admin');
    }
    // A web session's page read is still untouched.
    expect((await tab(h, {})).status).toBe(200);
  });
});

/**
 * Production shares one Mongo budget between replicas (RateLimitSharedModule)
 * and that store answers with a Promise (#5706 review r1 M1), so the same
 * case runs on the in-memory store, on it answered a tick later, and on the
 * production store class over a fake collection.
 */
describe.each<[string, () => RateLimitHitStore]>([
  ['a shared in-memory store', () => new MemoryRateLimitHitStore()],
  ['an async store answering a tick later', laterTickMemoryStore],
  [
    'the production MongoRateLimitHitStore over a fake collection',
    fakeMongoRateLimitStore,
  ],
])(
  'the WebMCP budget across API replicas on %s (#5706 L1)',
  (_name, makeStore) => {
    let replicas: Harness[] = [];
    beforeAll(async () => {
      setSharedRateLimitStore(makeStore());
      replicas = [await makeApp(), await makeApp()];
    });
    afterAll(async () => {
      await Promise.all(replicas.map((replica) => replica.app.close()));
      setSharedRateLimitStore(undefined);
    });

    it(`holds ${BUDGET} in all when three tabs land on two replicas`, async () => {
      const responses = await burst(replicas, 3, BUDGET);

      expect(statuses(responses)).toEqual({ 200: BUDGET, 429: BUDGET * 2 });
      for (const refused of responses.filter((r) => r.status === 429)) {
        expect(refused.body).toMatchObject({
          code: 'RATE_LIMITED',
          bucket: 'webmcp-admin',
        });
      }
      const served = replicas.reduce(
        (sum, replica) => sum + replica.claims.findAll.mock.calls.length,
        0,
      );
      expect(served).toBe(BUDGET);
    });
  },
);
