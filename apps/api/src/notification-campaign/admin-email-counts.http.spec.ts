import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { MongoNotificationDeliveryAdapter } from 'src/notification/notification-delivery.mongo.adapter';
import { MongoNotificationSkipCountAdapter } from 'src/notification/notification-skip-count.mongo.adapter';
import { MongoOpsAlertDeliveryAdapter } from 'src/ops-alert/ops-alert-delivery.mongo.adapter';

import { AdminEmailCountsController } from './admin-email-counts.controller';
import { AdminEmailCountsService } from './admin-email-counts.service';

/**
 * #5723 (email slice 2.3): GET /admin/emails/counts on the wire. The REAL
 * controller, service, RolesGuard and RateLimitGuard, behind the REAL global
 * ValidationPipe and SanitisedExceptionFilter, so a refusal's code is what
 * the admin receives. The two ledgers are stand-ins with the count indexes;
 * the sign-in puts `sub`, `role` and any custom-role `permissions` on
 * req.user as AuthAdminGuard does, and the scope service answers the scope
 * named in `x-test-scope`.
 */
const PATH = '/admin/emails/counts';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

const SCOPES: Record<string, AdminGeoAccess> = {
  hq: { scope: { kind: 'hq' } as AdminGeoAccess['scope'], countrySet: 'all' },
  country: {
    scope: { kind: 'country', countryCodes: ['TH'] } as AdminGeoAccess['scope'],
    countrySet: ['TH'],
  },
  region: {
    scope: { kind: 'region', regionIds: ['sea'] } as AdminGeoAccess['scope'],
    countrySet: ['TH', 'VN'],
  },
};

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const permissions = header(req, 'x-test-permissions');
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'viewer-1',
      email: 'ops@gogocash.co',
      role: header(req, 'x-test-role') ?? 'viewer',
      ...(permissions === undefined
        ? {}
        : { permissions: permissions.split(',').filter(Boolean) }),
    };
    return true;
  },
};

const MEMBER_INDEXES = [
  { name: '_id_', key: { _id: 1 } },
  {
    name: 'event_key_1_channel_1_createdAt_-1',
    key: { event_key: 1, channel: 1, createdAt: -1 },
  },
];
const OPS_INDEXES = [
  { name: '_id_', key: { _id: 1 } },
  { name: 'event_key_1_createdAt_-1', key: { event_key: 1, createdAt: -1 } },
];

function ledger(groups: unknown[], indexes: Array<Record<string, unknown>>) {
  return {
    aggregate: jest.fn(() => ({ option: jest.fn().mockResolvedValue(groups) })),
    collection: { indexes: jest.fn().mockResolvedValue(indexes) },
  };
}

/** #5813: the skip counter's unique key, as the migration builds it. */
const SKIP_INDEXES = [
  { name: '_id_', key: { _id: 1 } },
  {
    name: 'notification_skip_count_unique_v1',
    key: { day: 1, event_key: 1, channel: 1, reason: 1 },
    unique: true,
  },
];
const SKIP_GROUPS = [
  {
    _id: {
      event_key: 'withdrawal.paid',
      channel: 'email',
      reason: 'opted_out',
    },
    count: 7,
    first_day: '2026-11-02',
  },
  {
    _id: {
      event_key: 'withdrawal.paid',
      channel: 'email',
      reason: 'duplicate',
    },
    count: 2,
    first_day: '2026-11-03',
  },
];

/**
 * By default the skip counter is NOT set up, so the first describe keeps
 * pinning what an API without the counter answers. `skipIndexes` sets it up.
 */
async function makeApp(
  memberIndexes = MEMBER_INDEXES,
  skipIndexes: Array<Record<string, unknown>> = [
    { name: '_id_', key: { _id: 1 } },
  ],
) {
  const member = ledger(
    [
      {
        _id: {
          event_key: 'withdrawal.paid',
          channel: 'email',
          status: 'sent',
        },
        count: 2,
        last_sent_at: new Date('2026-11-06T03:00:00.000Z'),
      },
    ],
    memberIndexes,
  );
  const ops = ledger([], OPS_INDEXES);
  const skips = ledger(SKIP_GROUPS, skipIndexes);
  const resolveFromRequest = jest.fn(
    (req: Request) => SCOPES[header(req, 'x-test-scope') ?? 'hq'],
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminEmailCountsController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      {
        provide: AdminEmailCountsService,
        useValue: new AdminEmailCountsService(
          new MongoNotificationDeliveryAdapter(member as never),
          new MongoOpsAlertDeliveryAdapter(ops as never),
          new MongoNotificationSkipCountAdapter(skips as never),
        ),
      },
      { provide: AdminScopeService, useValue: { resolveFromRequest } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, member, ops, skips, resolveFromRequest };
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

function get(h: Harness, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(PATH);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

describe('GET /admin/emails/counts over HTTP (#5723 slice 2.3)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('answers a head-office viewer the counts, with no member id anywhere', async () => {
    const res = await get(h, { 'x-test-sub': 'viewer-hq' });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'rows',
      'skips_recorded',
      'window',
    ]);
    expect(res.body.skips_recorded).toBe(false);
    expect(res.body.window).toMatchObject({
      days: 30,
      time_zone: 'Asia/Bangkok',
    });
    expect(
      res.body.rows.find(
        (row: { event_key: string; channel: string }) =>
          row.event_key === 'withdrawal.paid' && row.channel === 'email',
      ),
    ).toEqual({
      ledger: 'member',
      event_key: 'withdrawal.paid',
      channel: 'email',
      sent: 2,
      failed: 0,
      failed_by_kind: [],
      no_outcome: 0,
      last_sent_at: '2026-11-06T03:00:00.000Z',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/user_id|[0-9a-f]{24}|@/);
  });

  it('lets every built-in rank read, and a custom role only with notification:view', async () => {
    for (const role of [
      'viewer',
      'accountant',
      'support',
      'approver',
      'superadmin',
    ]) {
      const res = await get(h, {
        'x-test-sub': `rank-${role}`,
        'x-test-role': role,
      });
      expect({ role, status: res.status }).toEqual({ role, status: 200 });
    }
    const allowed = await get(h, {
      'x-test-sub': 'custom-ok',
      'x-test-role': 'ops_custom',
      'x-test-permissions': 'notification:view',
    });
    expect(allowed.status).toBe(200);

    const refused = await get(h, {
      'x-test-sub': 'custom-no',
      'x-test-role': 'ops_custom',
      'x-test-permissions': 'inbox:view',
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(FORBIDDEN);
  });

  it.each(['country', 'region'])(
    'refuses a %s-scoped Super Admin with 403 EMAIL_COUNTS_COUNTRY_SCOPED, the code surviving the filter',
    async (scope) => {
      h.member.aggregate.mockClear();
      const res = await get(h, {
        'x-test-sub': `scoped-${scope}`,
        'x-test-role': 'superadmin',
        'x-test-scope': scope,
      });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        statusCode: 403,
        code: 'EMAIL_COUNTS_COUNTRY_SCOPED',
        message:
          'Email counts cover every country, so only head office can see them.',
      });
      expect(h.member.aggregate).not.toHaveBeenCalled();
    },
  );
});

describe('GET /admin/emails/counts with no count index (#5723 slice 2.3)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp([{ name: '_id_', key: { _id: 1 } }]);
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('answers 503 EMAIL_COUNTS_INDEX_NOT_READY, the code surviving the filter, and scans nothing', async () => {
    const res = await get(h, { 'x-test-sub': 'viewer-503' });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      statusCode: 503,
      code: 'EMAIL_COUNTS_INDEX_NOT_READY',
      message:
        'Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.',
    });
    expect(h.member.aggregate).not.toHaveBeenCalled();
  });
});

describe('GET /admin/emails/counts rate limit (#5723 slice 2.3)', () => {
  // Its own app, so its own in-memory budget.
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('allows 10 reads a minute per admin; the 11th is 429, and another admin at the same address goes on', async () => {
    const as = (sub: string) =>
      get(h, { 'CF-Connecting-IP': '203.0.113.52', 'x-test-sub': sub });
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const response = await as('rate-a');
      expect({ attempt, status: response.status }).toEqual({
        attempt,
        status: 200,
      });
    }
    const blocked = await as('rate-a');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
      bucket: 'principal',
    });
    expect((await as('rate-b')).status).toBe(200);
  });
});

describe('GET /admin/emails/counts with the skip counter set up (#5813)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp(MEMBER_INDEXES, SKIP_INDEXES);
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('adds skips_recorded true, skips_since and skipped_by_reason on every row, and changes nothing else', async () => {
    const res = await get(h, { 'x-test-sub': 'viewer-skips' });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'rows',
      'skips_recorded',
      'skips_since',
      'window',
    ]);
    expect(res.body.skips_recorded).toBe(true);
    expect(res.body.skips_since).toBe('2026-11-02');
    expect(
      res.body.rows.find(
        (row: { event_key: string; channel: string }) =>
          row.event_key === 'withdrawal.paid' && row.channel === 'email',
      ),
    ).toEqual({
      // The ledger's own numbers are as they were.
      ledger: 'member',
      event_key: 'withdrawal.paid',
      channel: 'email',
      sent: 2,
      failed: 0,
      failed_by_kind: [],
      no_outcome: 0,
      last_sent_at: '2026-11-06T03:00:00.000Z',
      skipped_by_reason: [
        { reason: 'opted_out', count: 7 },
        { reason: 'duplicate', count: 2 },
      ],
    });
    for (const row of res.body.rows as Array<{
      skipped_by_reason?: unknown[];
    }>) {
      expect(Array.isArray(row.skipped_by_reason)).toBe(true);
    }
    expect(JSON.stringify(res.body)).not.toMatch(/user_id|[0-9a-f]{24}|@/);
  });

  it('keeps the same role floor: every built-in rank reads, a custom role only with notification:view', async () => {
    for (const role of [
      'viewer',
      'accountant',
      'support',
      'approver',
      'superadmin',
    ]) {
      const res = await get(h, {
        'x-test-sub': `rank-${role}`,
        'x-test-role': role,
      });
      expect({ role, status: res.status }).toEqual({ role, status: 200 });
    }
    const refused = await get(h, {
      'x-test-sub': 'custom-no',
      'x-test-role': 'ops_custom',
      'x-test-permissions': 'inbox:view',
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(FORBIDDEN);
  });

  it.each(['country', 'region'])(
    'still refuses a %s-scoped Super Admin with 403 EMAIL_COUNTS_COUNTRY_SCOPED and reads neither ledger nor the counter',
    async (scope) => {
      h.member.aggregate.mockClear();
      h.skips.aggregate.mockClear();
      h.skips.collection.indexes.mockClear();
      const res = await get(h, {
        'x-test-sub': `scoped-${scope}`,
        'x-test-role': 'superadmin',
        'x-test-scope': scope,
      });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        statusCode: 403,
        code: 'EMAIL_COUNTS_COUNTRY_SCOPED',
      });
      expect(h.member.aggregate).not.toHaveBeenCalled();
      expect(h.skips.aggregate).not.toHaveBeenCalled();
      expect(h.skips.collection.indexes).not.toHaveBeenCalled();
    },
  );
});

describe('GET /admin/emails/counts with the skip counter not set up (#5813)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('is not a refusal: 200 as before, skips_recorded false, no skip field, and the counter is not read', async () => {
    const res = await get(h, { 'x-test-sub': 'viewer-unset' });
    expect(res.status).toBe(200);
    expect(res.body.skips_recorded).toBe(false);
    expect(res.body).not.toHaveProperty('skips_since');
    for (const row of res.body.rows as object[]) {
      expect(row).not.toHaveProperty('skipped_by_reason');
    }
    expect(h.skips.aggregate).not.toHaveBeenCalled();
  });
});

describe('GET /admin/emails/counts when the counter index list cannot be read (#6111 review)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp(MEMBER_INDEXES, SKIP_INDEXES);
    h.skips.collection.indexes.mockRejectedValue(
      Object.assign(new Error('socket closed'), { code: 6 }),
    );
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('is a 200 with skips_recorded false, not a 500: the ledger counts still answer', async () => {
    const res = await get(h, { 'x-test-sub': 'viewer-check-fails' });
    expect(res.status).toBe(200);
    expect(res.body.skips_recorded).toBe(false);
    expect(res.body).not.toHaveProperty('skips_since');
    for (const row of res.body.rows as object[]) {
      expect(row).not.toHaveProperty('skipped_by_reason');
    }
    expect(
      res.body.rows.find(
        (row: { event_key: string; channel: string }) =>
          row.event_key === 'withdrawal.paid' && row.channel === 'email',
      ),
    ).toMatchObject({ sent: 2 });
    expect(h.skips.aggregate).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('socket closed');
  });

  it('leaves the refusals as they were: a country-scoped Super Admin is still 403 before any read', async () => {
    h.member.aggregate.mockClear();
    const res = await get(h, {
      'x-test-sub': 'scoped-check-fails',
      'x-test-role': 'superadmin',
      'x-test-scope': 'country',
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'EMAIL_COUNTS_COUNTRY_SCOPED' });
    expect(h.member.aggregate).not.toHaveBeenCalled();
  });
});
