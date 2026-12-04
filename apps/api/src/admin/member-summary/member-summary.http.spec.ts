import 'reflect-metadata';

import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import {
  ADMIN_AGENT_HEADER,
  ADMIN_V2_MEMBER_SUMMARY_ID_MESSAGE,
  ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_SUMMARY_PATH,
  ADMIN_V2_MEMBER_SUMMARY_READ_ACTION,
  adminV2MemberSummary,
} from '@gogocash/contracts';

jest.mock('@gogocash/contracts', () => {
  const actual = jest.requireActual<typeof import('@gogocash/contracts')>(
    '@gogocash/contracts',
  );
  const seen: string[] = [];
  const project = (row: object) => {
    seen.push(JSON.stringify(row));
    return actual.adminV2MemberSummary(row);
  };
  (project as { seen?: string[] }).seen = seen;
  return { ...actual, adminV2MemberSummary: project };
});

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MemberSummaryController } from './member-summary.controller';
import { MEMBER_SUMMARY_PORT_PROVIDER } from './member-summary.mongo.adapter';
import { MemberSummaryService } from './member-summary.service';

/**
 * #5708 S18 slice 3: `GET /admin/members/:id/summary`, the read behind
 * `get_member_summary`. The REAL controller, service, RolesGuard,
 * WebMcpBudgetGuard, RateLimitGuard and AdminActivityService. Only the
 * user, conversion and withdraw models, the country-scope service and the
 * sign-in are stood in.
 */
const ID = '66f1c2a9e4b07d3a1c5e8f20';
const VN_ID = '66f1c2a9e4b07d3a1c5e8f22';
const NULL_MARKET_ID = '66f1c2a9e4b07d3a1c5e8f24';
const VN_LABEL_ID = '66f1c2a9e4b07d3a1c5e8f26';
const NO_CREATED_ID = '66f1c2a9e4b07d3a1c5e8f28';
const MISSING_ID = '66f1c2a9e4b07d3a1c5e8f99';
const LINKED_ID = '66f1c2a9e4b07d3a1c5e8f30';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const JOINED = new Date('2026-07-18T16:30:00.000Z');

const SECRETS = [
  '1234567890',
  '9876543210',
  'Somchai Rakdee',
  'somchai@example.com',
  '+66812345678',
  '1103700123456',
  '99/1 Sukhumvit Road',
  'Bangkok Bank',
  'device-9f3a',
  '2026-09-01T00:00:00.000Z',
  'secret-token-value',
  'bearer-secret-token',
];

function poison(row: Record<string, unknown>): Record<string, unknown> {
  return {
    account_no: '1234567890',
    account_number: '9876543210',
    account_name: 'Somchai Rakdee',
    bank_name: 'Bangkok Bank',
    phone: '+66812345678',
    mobile: '+66812345678',
    email: 'somchai@example.com',
    username: 'Somchai Rakdee',
    national_id: '1103700123456',
    address: '99/1 Sukhumvit Road',
    legal_address: '99/1 Sukhumvit Road',
    device_id: 'device-9f3a',
    token: 'bearer-secret-token',
    idempotency_key: 'secret-token-value',
    status: '9876543210',
    ...row,
  };
}

const USERS: Record<string, Record<string, unknown>> = {
  [ID]: poison({
    _id: ID,
    market: 'TH',
    createdAt: JOINED,
    disabled: false,
    wallet_frozen: true,
    membership_tier: 'gogopass',
    email_verified: true,
    verified_phone_e164: '+66812345678',
    mycashback_linked_ids: [LINKED_ID],
    deletion_scheduled_for: new Date('2026-09-01T00:00:00.000Z'),
  }),
  [VN_ID]: poison({
    _id: VN_ID,
    market: 'VN',
    createdAt: JOINED,
  }),
  [VN_LABEL_ID]: poison({
    _id: VN_LABEL_ID,
    market: 'Vietnam',
    createdAt: JOINED,
    membership_tier: '9876543210',
  }),
  [NULL_MARKET_ID]: poison({
    _id: NULL_MARKET_ID,
    createdAt: JOINED,
    disabled: true,
  }),
  [NO_CREATED_ID]: poison({
    _id: NO_CREATED_ID,
    market: 'TH',
  }),
};

const SUMMARY = {
  id: ID,
  market: 'TH',
  member_since_day: '2026-07-18',
  status: 'active',
  membership: 'gogopass',
  counts: { conversions: 4, withdrawals: 1 },
  money: [
    { currency: 'THB', cashback_total: 15.75, withdrawn_total: 100.99 },
    { currency: 'USD', cashback_total: 2.5, withdrawn_total: 0 },
    { currency: 'unknown', cashback_total: 1.1, withdrawn_total: 0 },
  ],
  flags: {
    wallet_frozen: true,
    deletion_scheduled: true,
    email_verified: true,
    phone_verified: true,
    linked_mycashback: true,
  },
};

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

const ACCESS: Record<string, AdminGeoAccess> = {
  hq: HQ_ACCESS,
  th: { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: ['TH'] },
  vn: { scope: { kind: 'country', countryCodes: ['VN'] }, countrySet: ['VN'] },
  mekong: {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['TH', 'LA'],
  },
  none: { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
};

function matchedUserId(pipeline: unknown[]): string | undefined {
  const match = pipeline[0] as {
    $match?: { user_id?: { $in?: unknown[] } };
  };
  return (match?.$match?.user_id?.$in ?? [])
    .map((value) => String(value))
    .find((value) => /^[a-f0-9]{24}$/i.test(value))
    ?.toLowerCase();
}

function rowsFor(kind: 'conversion' | 'withdraw', pipeline: unknown[]) {
  const text = JSON.stringify(pipeline);
  if (!text.includes('user_id')) {
    return [
      {
        _id: 'THB',
        count: 99,
        cashback_total: 9999.999,
        withdrawn_total: 9999.999,
      },
    ];
  }
  if (matchedUserId(pipeline) !== ID) return [];
  if (kind === 'conversion') {
    return [
      { _id: 'THB', count: 2, cashback_total: 15.759 },
      { _id: 'usd', count: 1, cashback_total: 2.5 },
      { _id: '9876543210', count: 1, cashback_total: 1.109 },
    ];
  }
  const withdrawn = text.includes('parent_withdraw_id')
    ? 100.999
    : 100.999 + 50.555;
  return [{ _id: 'THB', count: 1, withdrawn_total: withdrawn }];
}

function makeAppModels() {
  const selects: string[] = [];
  const aggregates: unknown[][] = [];
  const maxTimes: number[] = [];
  const findOne = jest.fn((filter: { _id?: unknown }) => {
    const query = {
      select: (fields: string) => {
        selects.push(fields);
        return query;
      },
      lean: () => query,
      exec: async () => USERS[String(filter._id)] ?? null,
    };
    return query;
  });
  function aggregate(kind: 'conversion' | 'withdraw') {
    return (pipeline: unknown[]) => {
      aggregates.push(pipeline);
      const query = {
        option(opts: { maxTimeMS?: number }) {
          if (typeof opts?.maxTimeMS === 'number')
            maxTimes.push(opts.maxTimeMS);
          return query;
        },
        exec: async () => rowsFor(kind, pipeline),
      };
      return query;
    };
  }
  return {
    userModel: { findOne },
    conversionModel: { aggregate: jest.fn(aggregate('conversion')) },
    withdrawModel: { aggregate: jest.fn(aggregate('withdraw')) },
    selects,
    aggregates,
    maxTimes,
  };
}

async function makeApp() {
  const models = makeAppModels();
  const stored: Record<string, unknown>[] = [];
  const activityModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      stored.push(doc);
      return doc;
    }),
  };
  const scope = {
    resolveFromRequest: jest.fn(async (req: Request) => {
      const access = ACCESS[header(req, 'x-test-scope') ?? 'hq'];
      if (!access) throw new Error('unknown test scope');
      return access;
    }),
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [MemberSummaryController],
    providers: [
      Reflector,
      RolesGuard,
      WebMcpBudgetGuard,
      RateLimitGuard,
      MemberSummaryService,
      // #6402 Part 6: the real adapter, over the stand-in models below.
      MEMBER_SUMMARY_PORT_PROVIDER,
      AdminActivityService,
      ADMIN_ACTIVITY_PORT_PROVIDER,
      { provide: AdminScopeService, useValue: scope },
      {
        provide: getModelToken(AdminActivityEvent.name),
        useValue: activityModel,
      },
      { provide: getModelToken(User.name), useValue: models.userModel },
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(models.userModel as never),
      },
      {
        provide: getModelToken(Conversion.name),
        useValue: models.conversionModel,
      },
      { provide: getModelToken(Withdraw.name), useValue: models.withdrawModel },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, stored, activityModel, scope, ...models };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

function get(h: Harness, id: string, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(
    `${ADMIN_V2_MEMBER_SUMMARY_PATH}/${id}/summary`,
  );
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

function noSecrets(body: unknown) {
  const text = JSON.stringify(body);
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
  }
}

/** Secrets that are not a legitimate projector input. The currency line may carry `9876543210`. */
const PROJECTOR_LEAKS = SECRETS.filter((secret) => secret !== '9876543210');

function expectProjectorAllowlist() {
  const seen = (adminV2MemberSummary as unknown as { seen?: string[] }).seen;
  expect(seen?.length ?? 0).toBeGreaterThan(0);
  for (const text of seen ?? []) {
    for (const secret of PROJECTOR_LEAKS) {
      expect(text).not.toContain(secret);
    }
  }
}

const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };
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

describe('GET /admin/members/:id/summary (#5708 S18 slice 3)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeApp();
  });
  afterEach(async () => {
    await h?.app.close();
  });

  it('returns one redacted summary: 2-decimal money and a Bangkok day, and nothing sensitive', async () => {
    const response = await get(h, ID);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(SUMMARY);
    const fields = h.selects[0]?.split(/\s+/) ?? [];
    expect(fields).toContain('market');
    expect(fields).not.toContain('email');
    expect(fields).not.toContain('mobile');
    expect(fields).not.toContain('username');
    expect(fields).not.toContain('address');
    expect(h.maxTimes).toEqual([5000, 5000]);
    expect(JSON.stringify(h.aggregates[0])).toContain('user_id');
    expect(JSON.stringify(h.aggregates[1])).toContain('user_id');
    expect(JSON.stringify(h.aggregates[1])).toContain('parent_withdraw_id');
    // Rejected cashback was never earned; a rejected or returned payout never left.
    const [conversionMatch, withdrawMatch] = h.aggregates.map(
      (pipeline) => (pipeline[0] as { $match: Record<string, unknown> }).$match,
    );
    expect(conversionMatch?.conversion_status).toEqual({ $ne: 'rejected' });
    expect(withdrawMatch?.status).toEqual({ $nin: ['rejected', 'returned'] });
    noSecrets(response.body);
    expectProjectorAllowlist();
  });

  it('answers 404 for an unknown id, and does not log it', async () => {
    const response = await get(h, MISSING_ID);

    expect(response.status).toBe(404);
    expect(response.body.message).toBe(
      ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
    );
    expect(h.aggregates).toHaveLength(0);
    expect(h.stored).toHaveLength(0);
    noSecrets(response.body);
  });

  it('answers 400 for an id that is not 24 hex, before anything is read', async () => {
    const response = await get(h, 'not-an-id');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(ADMIN_V2_MEMBER_SUMMARY_ID_MESSAGE);
    expect(h.userModel.findOne).not.toHaveBeenCalled();
    expect(h.aggregates).toHaveLength(0);
    expect(h.stored).toHaveLength(0);
  });

  it('answers 404 when the member has no join time, before the totals are read', async () => {
    const response = await get(h, NO_CREATED_ID);

    expect(response.status).toBe(404);
    expect(response.body.message).toBe(
      ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
    );
    expect(h.userModel.findOne).toHaveBeenCalled();
    expect(h.aggregates).toHaveLength(0);
    expect(h.stored).toHaveLength(0);
    noSecrets(response.body);
  });

  describe('country scope', () => {
    it('answers a country admin the missing-id 404 for a member in another market', async () => {
      const response = await get(h, VN_ID, { 'x-test-scope': 'th' });

      expect(response.status).toBe(404);
      expect(response.body.message).toBe(
        ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
      );
      expect(h.aggregates).toHaveLength(0);
      expect(h.stored).toHaveLength(0);
      noSecrets(response.body);
    });

    it('scopes a stored country label by its code, not as Thailand', async () => {
      const th = await get(h, VN_LABEL_ID, { 'x-test-scope': 'th' });
      expect(th.status).toBe(404);
      expect(th.body.message).toBe(ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE);
      expect(h.aggregates).toHaveLength(0);
      expect(h.stored).toHaveLength(0);

      const vn = await get(h, VN_LABEL_ID, { 'x-test-scope': 'vn' });
      expect(vn.status).toBe(200);
      expect(vn.body.market).toBeNull();
      expect(vn.body.membership).toBe('none');
      expect(JSON.stringify(vn.body)).not.toContain('Vietnam');
      expect(JSON.stringify(vn.body)).not.toContain('9876543210');
      expect(h.stored[h.stored.length - 1]).toMatchObject({
        metadata: { market: 'VN', subject_ids: [VN_LABEL_ID] },
      });
      expect(JSON.stringify(h.stored)).not.toContain('Vietnam');
    });

    it('lets a region lead read a market in the region, and refuses one outside it', async () => {
      const inside = await get(h, ID, { 'x-test-scope': 'mekong' });
      expect(inside.status).toBe(200);
      expect(inside.body.market).toBe('TH');

      const outside = await get(h, VN_ID, { 'x-test-scope': 'mekong' });
      expect(outside.status).toBe(404);
      expect(outside.body.message).toBe(
        ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
      );
      noSecrets(outside.body);
    });

    it('treats a member with no market as Thailand, and projects the market as null', async () => {
      const th = await get(h, NULL_MARKET_ID, { 'x-test-scope': 'th' });
      expect(th.status).toBe(200);
      expect(th.body.market).toBeNull();
      expect(th.body.status).toBe('disabled');
      expect(th.body.membership).toBe('none');
      expect(th.body.flags).toEqual({
        wallet_frozen: false,
        deletion_scheduled: false,
        email_verified: false,
        phone_verified: false,
        linked_mycashback: false,
      });
      expect(th.body.counts).toEqual({ conversions: 0, withdrawals: 0 });
      expect(th.body.money).toEqual([]);
      noSecrets(th.body);

      const vn = await get(h, NULL_MARKET_ID, { 'x-test-scope': 'vn' });
      expect(vn.status).toBe(404);
      expect(vn.body.message).toBe(ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE);
      noSecrets(vn.body);
    });

    it('refuses an admin whose countries resolve to none, before anything is read', async () => {
      const response = await get(h, ID, { 'x-test-scope': 'none' });

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(h.userModel.findOne).not.toHaveBeenCalled();
      expect(h.aggregates).toHaveLength(0);
      expect(h.stored).toHaveLength(0);
    });
  });

  describe('roles', () => {
    it.each([
      'viewer',
      'accountant',
      'support',
      'editor',
      'approver',
      'admin',
      'superadmin',
      'super_admin',
    ])('admits %s', async (role) => {
      expect((await get(h, ID, { 'x-test-role': role })).status).toBe(200);
    });

    it.each(['marketing_ops', 'custom-role-1'])(
      'refuses the custom role %s before the scope, the read or the log',
      async (role) => {
        const response = await get(h, ID, { 'x-test-role': role });

        expect(response.status).toBe(403);
        expect(response.body.message).toBe(FORBIDDEN);
        expect(h.scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(h.userModel.findOne).not.toHaveBeenCalled();
        expect(h.aggregates).toHaveLength(0);
        expect(h.stored).toHaveLength(0);
      },
    );
  });

  describe('the access log', () => {
    it('writes one read entry before the summary, with the member id and no secret', async () => {
      const response = await get(h, ID);

      expect(response.status).toBe(200);
      expect(h.stored).toHaveLength(1);
      expect(h.stored[0]).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'Support One',
        action: ADMIN_V2_MEMBER_SUMMARY_READ_ACTION,
        entity_type: 'user',
        entity_id: ID,
        summary: 'Viewed a member summary',
        access_kind: 'read',
        metadata: { market: 'TH', subject_ids: [ID] },
      });
      expect(h.stored[0]).not.toHaveProperty('via');
      noSecrets(h.stored[0]);
    });

    it("marks the in-page agent's read via webmcp", async () => {
      const response = await get(h, ID, AGENT);

      expect(response.status).toBe(200);
      expect(h.stored[0]).toMatchObject({ via: 'webmcp' });
    });

    it('sends nothing when the entry cannot be written', async () => {
      h.activityModel.create.mockRejectedValueOnce(new Error('write failed'));

      const response = await get(h, ID);

      expect(response.status).toBe(500);
      noSecrets(response.body);
      expect(JSON.stringify(response.body)).not.toContain('cashback_total');
    });
  });

  describe('limits', () => {
    it("spends the admin's agent budget: the 23rd call in a minute is 429", async () => {
      for (let i = 0; i < 22; i += 1) {
        expect((await get(h, ID, AGENT)).status).toBe(200);
      }
      const refused = await get(h, ID, AGENT);
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'webmcp-admin',
      });
      expect(
        (await get(h, ID, { ...AGENT, 'x-test-sub': 'admin-2' })).status,
      ).toBe(200);
    });

    it('limits every client to 60 reads a minute', async () => {
      for (let i = 0; i < 60; i += 1) {
        expect((await get(h, ID)).status).toBe(200);
      }
      const refused = await get(h, ID);
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({ code: 'RATE_LIMITED' });
    });
  });
});
