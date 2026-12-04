import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { MissingOrdersController } from '../missing-orders/missing-orders.controller';
import { MissingOrdersService } from '../missing-orders/missing-orders.service';
import { RolesGuard } from '../roles.guard';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from './admin-activity.mongo.adapter';
import { AdminActivityService } from './admin-activity.service';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';

/**
 * #5706 S17: a read the admin's in-page browser agent makes is logged as
 * `via: webmcp`, and the header that says so grants nothing. The REAL
 * missing-orders list (the `list_missing_orders` tool's route), RolesGuard,
 * RateLimitGuard and AdminActivityService, behind the REAL global pipe and
 * filter; only the claims service, the activity model and the sign-in are
 * stood in. The sign-in puts `sub` and `role` on req.user as AuthAdminGuard
 * does, so the role gate is the real one.
 */
const PATH = '/admin/missing-orders';
const CLAIMANT_ID = '665f0c0ffee00000000000a1';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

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
    };
    return true;
  },
};

async function makeApp() {
  const stored: Record<string, unknown>[] = [];
  const activityModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      stored.push(doc);
      return doc;
    }),
  };
  const claims = {
    findAll: jest.fn(async () => ({
      data: [{ id: 'claim-1', userId: CLAIMANT_ID }],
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
        useValue: activityModel,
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
  return { app, stored, claims };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  // A local shell may set either; the budget test below assumes neither.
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

function get(h: Harness, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(PATH);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };

describe('GET /admin/missing-orders: via browser agent (#5706 S17)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });
  beforeEach(() => {
    h.stored.length = 0;
    h.claims.findAll.mockClear();
  });

  it('logs a WebMCP read as via webmcp, on the read row, with the same metadata as a page read', async () => {
    const response = await get(h, AGENT);

    expect(response.status).toBe(200);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]).toMatchObject({
      actor_id: 'admin-1',
      action: 'missing_order.list_viewed',
      access_kind: 'read',
      via: 'webmcp',
      metadata: { result_count: 1, subject_ids: [CLAIMANT_ID] },
    });
    expect(h.stored[0].metadata).not.toHaveProperty('via');
  });

  it('logs a page read with no via', async () => {
    const response = await get(h);

    expect(response.status).toBe(200);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]).toMatchObject({
      action: 'missing_order.list_viewed',
      access_kind: 'read',
    });
    expect(h.stored[0]).not.toHaveProperty('via');
  });

  it('stores no via for any other value of the header', async () => {
    const response = await get(h, { [ADMIN_AGENT_HEADER]: 'WebMCP' });

    expect(response.status).toBe(200);
    expect(h.stored[0]).not.toHaveProperty('via');
  });

  it('grants nothing: a custom role sending the header is refused as without it, and nothing is read or logged', async () => {
    for (const headers of [{}, AGENT]) {
      const response = await get(h, {
        ...headers,
        'x-test-role': 'marketing_ops',
      });
      expect(response.status).toBe(403);
      expect(response.body.message).toBe(FORBIDDEN);
    }
    expect(h.claims.findAll).not.toHaveBeenCalled();
    expect(h.stored).toHaveLength(0);
  });
});

describe('GET /admin/missing-orders rate limit: the header buys no budget (#5706 S17)', () => {
  // Its own app, so its own Reflector and in-memory budget.
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('counts agent and page reads in one bucket: 60 a minute between them, the 61st is 429 either way', async () => {
    const from = (headers: Record<string, string>) =>
      get(h, { ...headers, 'CF-Connecting-IP': '203.0.113.41' });
    // Every third call is the agent's: 20, its own budget's whole minute
    // (#5706 L1, `webmcp-budget.http.spec.ts`), and 40 from the page.
    for (let attempt = 1; attempt <= 60; attempt += 1) {
      const response = await from(attempt % 3 === 0 ? AGENT : {});
      expect({ attempt, status: response.status }).toEqual({
        attempt,
        status: 200,
      });
    }

    expect((await from(AGENT)).status).toBe(429);
    expect((await from({})).status).toBe(429);
    expect(h.claims.findAll).toHaveBeenCalledTimes(60);
  });
});

describe('the agent header is read only by the read log and the agent budget (#5706 S17, L1)', () => {
  const SRC = join(__dirname, '..', '..');

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
        ? [path]
        : [];
    });
  }

  // The budget guard only refuses (`webmcp-budget.guard.spec.ts`); no role,
  // scope or other limit can branch on the header.
  it('names the header in admin-activity-read.ts and the WebMCP budget guard, nowhere else', () => {
    const readers = sources(SRC)
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return (
          text.includes('ADMIN_AGENT_HEADER') || /x-admin-agent/i.test(text)
        );
      })
      .map((path) => relative(SRC, path).split('\\').join('/'))
      .sort();

    expect(readers).toEqual([
      'admin/activity/admin-activity-read.ts',
      'auth/webmcp-budget.guard.ts',
    ]);
  });
});
