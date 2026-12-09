import 'reflect-metadata';

import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import {
  ADMIN_AGENT_HEADER,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_NUMBERS_PATH,
  ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
  ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
} from '@gogocash/contracts';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { DashboardController } from './dashboard.controller';
import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard.service';

/**
 * #5708 S18 slice 1: `GET /admin/dashboard/numbers`, the read behind the
 * admin WebMCP and Admin MCP tool `get_dashboard_numbers`. The REAL
 * controller, DashboardService, RolesGuard, WebMcpBudgetGuard,
 * RateLimitGuard and AdminActivityService, behind the REAL global pipe and
 * filter; only the database models, the country-scope service and the
 * sign-in are stood in. The sign-in puts `sub` and `role` on req.user as
 * AuthAdminGuard does, so the role gate is the real one.
 */
const PATH = ADMIN_V2_DASHBOARD_NUMBERS_PATH;
const NOW = new Date('2026-07-18T12:00:00.000Z');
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

/** The countries each test admin holds, as AdminScopeService resolves them. */
const ACCESS: Record<string, AdminGeoAccess> = {
  hq: HQ_ACCESS,
  th: { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: ['TH'] },
  mekong: {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['TH', 'LA'],
  },
  none: { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
};

type Filter = Record<string, unknown>;

/** The insights read's models, answering the rows each test needs. */
function makeModels() {
  const userModel = {
    // The members in scope, those who joined this window and the window
    // before; every other count (missing or future dates, growth) is 0.
    countDocuments: jest.fn(async (filter: Filter = {}) => {
      const createdAt = filter.createdAt as
        { $gte?: Date; $lte?: Date } | undefined;
      if (createdAt?.$gte && createdAt.$lte) {
        return createdAt.$lte.getTime() === NOW.getTime() ? 7 : 4;
      }
      if (createdAt || '$or' in filter || 'disabled' in filter) return 0;
      return 120;
    }),
    aggregate: jest.fn(async () => [{}]),
    distinct: jest.fn(async () => []),
  };
  const myCashbackModel = { countDocuments: jest.fn(async () => 777) };
  const conversionModel = {
    aggregate: jest.fn(async () => [
      {
        currentTotals: [
          { count: 9, totalPayout: 50.25, totalSaleAmount: 1000.5 },
        ],
        priorTotals: [{ count: 6, totalPayout: 45, totalSaleAmount: 900 }],
        byStatus: [{ _id: 'approved', count: 9 }],
        currencyBreakdown: [
          { _id: 'THB', conversions: 7, gmv: 1000.5, payout: 50.25 },
          { _id: 'USD', conversions: 2, gmv: 40.129, payout: 2.5 },
        ],
        priorCurrencyBreakdown: [
          { _id: 'THB', conversions: 6, gmv: 900, payout: 45 },
        ],
        topOffers: [
          {
            _id: { networkId: 'involve', providerAccount: 'a', offerId: 1 },
            latest: { offerName: 'Partner text the model must not see' },
            conversions: 9,
            gmv: 1000.5,
            payout: 50.25,
          },
        ],
        networkBreakdown: [],
        timeSeries: [],
        dataQuality: [],
      },
    ]),
    distinct: jest.fn(async () => []),
  };
  const withdrawModel = {
    aggregate: jest.fn(async (pipeline: Array<Record<string, Filter>>) => {
      // The status buckets read THB requests; the bank-details read every
      // currency (#4965).
      if (pipeline[0]?.$match?.currency === 'THB') {
        return [
          {
            _id: 'pending',
            count: 3,
            totalAmount: 1500.75,
            oldestAt: new Date('2026-07-10T03:00:00.000Z'),
            pendingOver48h: 2,
          },
          { _id: 'paid', count: 4, totalAmount: 2000 },
          { _id: 'rejected', count: 1, totalAmount: 99 },
        ];
      }
      return [
        { _id: 'THB', count: 2, minor: 150050 },
        { _id: 'USD', count: 1, minor: 1234 },
      ];
    }),
    countDocuments: jest.fn(async () => 0),
    distinct: jest.fn(async () => []),
  };
  const empty = () => ({
    aggregate: jest.fn(async () => [{}]),
    distinct: jest.fn(async () => []),
  });
  const cacheManager = {
    get: jest.fn(async () => undefined),
    set: jest.fn(async () => undefined),
  };
  // A readable Fee Structure, so a read that asked for GoGoCash's share
  // would send its share read (#4366).
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ system: 30, max_cap: 100 }) }),
    })),
  };
  return {
    feeRateModel,
    userModel,
    myCashbackModel,
    conversionModel,
    withdrawModel,
    questModel: empty(),
    deeplinkModel: empty(),
    offerModel: empty(),
    favoriteOfferModel: { aggregate: jest.fn(async () => []) },
    pointModel: empty(),
    cacheManager,
  };
}

type Models = ReturnType<typeof makeModels>;

/** True once the insights read has touched any model. */
function anythingRead(models: Models): boolean {
  return [
    models.userModel.countDocuments,
    models.userModel.aggregate,
    models.myCashbackModel.countDocuments,
    models.conversionModel.aggregate,
    models.withdrawModel.aggregate,
  ].some((fn) => fn.mock.calls.length > 0);
}

async function makeApp() {
  const models = makeModels();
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
    controllers: [DashboardController],
    providers: [
      Reflector,
      RolesGuard,
      WebMcpBudgetGuard,
      RateLimitGuard,
      AdminActivityService,
      ADMIN_ACTIVITY_PORT_PROVIDER,
      { provide: AdminScopeService, useValue: scope },
      {
        provide: getModelToken(AdminActivityEvent.name),
        useValue: activityModel,
      },
      {
        provide: DashboardService,
        useFactory: () =>
          new DashboardService(
            new MongoDashboardMembersAdapter(
              models.userModel as never,
              models.myCashbackModel as never,
              models.deeplinkModel as never,
              models.conversionModel as never,
              models.pointModel as never,
              models.withdrawModel as never,
            ),
            new MongoDashboardMoneyAdapter(
              models.conversionModel as never,
              models.withdrawModel as never,
              models.feeRateModel as never,
            ),
            new MongoDashboardEngagementAdapter(
              models.questModel as never,
              models.deeplinkModel as never,
              models.offerModel as never,
              models.favoriteOfferModel as never,
              models.pointModel as never,
            ),
            models.cacheManager as never,
          ),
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
  return { app, models, stored, activityModel, scope };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

function get(
  h: Harness,
  query: Record<string, string> = {},
  headers: Record<string, string> = {},
) {
  let call = request(h.app.getHttpServer()).get(PATH).query(query);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  // A local shell may set either; the limit tests below assume neither.
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.CF_EDGE_SECRET;
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
  // Only the clock is frozen: supertest and Nest keep their real timers.
  jest
    .useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    })
    .setSystemTime(NOW);
});

afterAll(() => {
  jest.useRealTimers();
  for (const spy of logSpies) spy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** The answer for the fixture rows above, 30 days, every market. */
const NUMBERS_30D = {
  range: '30d',
  // 30 whole Bangkok days ending today: from 00:00 Bangkok on 19 June.
  period: {
    from: '2026-06-18T17:00:00.000Z',
    to: '2026-07-18T12:00:00.000Z',
  },
  market: null,
  members: { total: 120, joined_in_period: 7, joined_in_prior_period: 4 },
  conversions: {
    count: 9,
    prior_count: 6,
    by_currency: [
      { currency: 'THB', conversions: 7, sale_amount: 1000.5, payout: 50.25 },
      { currency: 'USD', conversions: 2, sale_amount: 40.12, payout: 2.5 },
    ],
    prior_by_currency: [
      { currency: 'THB', conversions: 6, sale_amount: 900, payout: 45 },
    ],
  },
  withdrawals: {
    currency: 'THB',
    pending: {
      count: 3,
      total: 1500.75,
      oldest_at: '2026-07-10T03:00:00.000Z',
    },
    approved: { count: 4, total: 2000 },
    rejected: { count: 1 },
    pending_over_48h: 2,
    awaiting_bank_details: [
      { currency: 'THB', count: 2, total: 1500.5 },
      { currency: 'USD', count: 1, total: 12.34 },
    ],
  },
  last_updated: '2026-07-18T12:00:00.000Z',
};

describe('GET /admin/dashboard/numbers (#5708 S18 slice 1)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeApp();
  });
  afterEach(async () => {
    await h?.app.close();
  });

  describe('the answer', () => {
    it("is the dashboard's members, conversions and withdrawal queue, under the tool's names, and nothing else", async () => {
      const response = await get(h);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(NUMBERS_30D);
    });

    it('leaves out every block with no market, the partner text and the share', async () => {
      const response = await get(h);
      expect(response.status).toBe(200);
      const text = JSON.stringify(response.body);

      // MyCashback reach (777), growth truth, alerts, Top brands, By
      // partner, the day chart and GoGoCash's share.
      expect(text).not.toContain('777');
      for (const key of [
        'mycashback',
        'growth',
        'alerts',
        'topOffers',
        'networkBreakdown',
        'statistics',
        'quests',
        'rewards',
        'catalogHealth',
        'memberCashback',
        'gogocashShare',
        'Partner text',
      ]) {
        expect(text.toLowerCase()).not.toContain(key.toLowerCase());
      }
    });

    it('reads the window asked for: 7 Bangkok days, today included', async () => {
      const response = await get(h, { range: '7d' });

      expect(response.status).toBe(200);
      expect(response.body.range).toBe('7d');
      expect(response.body.period).toEqual({
        from: '2026-07-11T17:00:00.000Z',
        to: '2026-07-18T12:00:00.000Z',
      });
    });

    it('answers all time with no period before', async () => {
      const response = await get(h, { range: 'all' });

      expect(response.status).toBe(200);
      expect(response.body.range).toBe('all');
      expect(response.body.period.from).toBe('1970-01-01T00:00:00.000Z');
      expect(response.body.members.joined_in_prior_period).toBeNull();
      expect(response.body.conversions.prior_count).toBeNull();
      expect(response.body.conversions.prior_by_currency).toBeNull();
    });

    it('never asks the insights read for the share', async () => {
      expect((await get(h)).status).toBe(200);

      // A readable Fee Structure is wired, so a share read would be a second
      // conversion read after the Fee Structure read.
      expect(h.models.feeRateModel.findOne).not.toHaveBeenCalled();
      expect(h.models.conversionModel.aggregate).toHaveBeenCalledTimes(1);
    });

    it('says null, never 0, when the bank-details read fails', async () => {
      h.models.withdrawModel.aggregate.mockImplementation(
        async (pipeline: Array<Record<string, Filter>>) => {
          if (pipeline[0]?.$match?.currency === 'THB') return [];
          throw new Error('operation exceeded time limit');
        },
      );

      const response = await get(h);

      expect(response.status).toBe(200);
      expect(response.body.withdrawals.awaiting_bank_details).toBeNull();
    });
  });

  describe('the query', () => {
    it.each(['custom:2026-07-01:2026-07-02', '7D', '', '14d', 'all '])(
      'refuses range %p with the contract words, before anything is read or logged',
      async (range) => {
        const response = await get(h, { range });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(
          ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
        );
        expect(anythingRead(h.models)).toBe(false);
        expect(h.stored).toHaveLength(0);
      },
    );

    it('refuses a range sent twice', async () => {
      const response = await request(h.app.getHttpServer()).get(
        `${PATH}?range=7d&range=30d`,
      );

      expect(response.status).toBe(400);
      expect(anythingRead(h.models)).toBe(false);
    });

    it.each(['THA', 'T', 'T1', 'Thailand'])(
      'refuses market %p with the contract words',
      async (market) => {
        const response = await get(h, { market });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(ADMIN_V2_DASHBOARD_MARKET_MESSAGE);
        expect(anythingRead(h.models)).toBe(false);
      },
    );

    it('refuses any other key', async () => {
      const response = await get(h, { include: 'share' });

      expect(response.status).toBe(400);
      expect(anythingRead(h.models)).toBe(false);
    });

    it('reads a market upper case, and names it on the answer', async () => {
      const response = await get(h, { market: 'th' });

      expect(response.status).toBe(200);
      expect(response.body.market).toBe('TH');
      expect(h.models.userModel.countDocuments).toHaveBeenCalledWith(
        mergeMarketScope({}, ['TH']),
      );
    });

    it('reads an empty market as every market the admin may see', async () => {
      const response = await get(h, { market: '' });

      expect(response.status).toBe(200);
      expect(response.body.market).toBeNull();
    });
  });

  describe('country scope', () => {
    it("holds a country admin to their country when no market is asked for: Thailand's members only", async () => {
      const response = await get(h, {}, { 'x-test-scope': 'th' });

      expect(response.status).toBe(200);
      expect(response.body.market).toBeNull();
      expect(h.models.userModel.countDocuments).toHaveBeenCalledWith(
        mergeMarketScope({}, ['TH']),
      );
      // The members total is never the unscoped count.
      expect(h.models.userModel.countDocuments).not.toHaveBeenCalledWith({});
      const [statusBuckets] = h.models.withdrawModel.aggregate.mock.calls.find(
        ([pipeline]) => pipeline[0]?.$match?.currency === 'THB',
      )!;
      expect(statusBuckets[0].$match).toEqual(
        mergeMarketScope({ currency: 'THB' }, ['TH']),
      );
    });

    it('refuses a country admin a market outside their countries (403), before anything is read or logged', async () => {
      const response = await get(h, { market: 'VN' }, { 'x-test-scope': 'th' });

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(response.body).not.toHaveProperty('code');
      expect(anythingRead(h.models)).toBe(false);
      expect(h.stored).toHaveLength(0);
    });

    it("lets a region lead read one of the region's countries, and no other", async () => {
      const inside = await get(
        h,
        { market: 'LA' },
        { 'x-test-scope': 'mekong' },
      );
      expect(inside.status).toBe(200);
      expect(inside.body.market).toBe('LA');
      expect(h.models.userModel.countDocuments).toHaveBeenCalledWith(
        mergeMarketScope({}, ['LA']),
      );

      const outside = await get(
        h,
        { market: 'VN' },
        { 'x-test-scope': 'mekong' },
      );
      expect(outside.status).toBe(403);
      expect(outside.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    });

    it("holds a region lead to the region's countries when no market is asked for", async () => {
      const response = await get(h, {}, { 'x-test-scope': 'mekong' });

      expect(response.status).toBe(200);
      expect(h.models.userModel.countDocuments).toHaveBeenCalledWith(
        mergeMarketScope({}, ['TH', 'LA']),
      );
      expect(h.models.userModel.countDocuments).not.toHaveBeenCalledWith({});
    });

    it('refuses an admin whose countries resolve to none, before anything is read', async () => {
      const response = await get(h, {}, { 'x-test-scope': 'none' });

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(anythingRead(h.models)).toBe(false);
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
      const response = await get(h, {}, { 'x-test-role': role });

      expect(response.status).toBe(200);
    });

    it.each(['marketing_ops', 'custom-role-1'])(
      'refuses the custom role %s before the scope, the read or the log, with or without the agent header',
      async (role) => {
        for (const headers of [{}, AGENT]) {
          const response = await get(
            h,
            {},
            { ...headers, 'x-test-role': role },
          );
          expect(response.status).toBe(403);
          expect(response.body.message).toBe(FORBIDDEN);
        }
        expect(h.scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(anythingRead(h.models)).toBe(false);
        expect(h.stored).toHaveLength(0);
      },
    );
  });

  describe('the access log', () => {
    it('writes one read entry per read: the action, the admin and the market asked for, never a number', async () => {
      const response = await get(h, { market: 'TH' });

      expect(response.status).toBe(200);
      expect(h.stored).toHaveLength(1);
      expect(h.stored[0]).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
        entity_type: 'dashboard',
        access_kind: 'read',
        metadata: { market: 'TH' },
      });
      expect(h.stored[0]).not.toHaveProperty('via');
      const metadata = JSON.stringify(h.stored[0].metadata);
      expect(metadata).not.toContain('1500');
      expect(metadata).not.toContain('120');
    });

    it('names no market on the entry when none was asked for', async () => {
      await get(h);

      expect(h.stored).toHaveLength(1);
      expect(h.stored[0].metadata).not.toHaveProperty('market');
    });

    it("marks the in-page agent's read via webmcp", async () => {
      const response = await get(h, {}, AGENT);

      expect(response.status).toBe(200);
      expect(h.stored).toHaveLength(1);
      expect(h.stored[0]).toMatchObject({
        action: ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
        via: 'webmcp',
      });
    });

    it('fails the read, and sends no numbers, when its entry cannot be written', async () => {
      h.activityModel.create.mockRejectedValueOnce(new Error('write failed'));

      const response = await get(h);

      expect(response.status).toBe(500);
      expect(response.body).not.toHaveProperty('members');
      expect(response.body).not.toHaveProperty('conversions');
    });
  });

  describe('limits', () => {
    it("spends the admin's agent budget: 22 agent calls a minute, the 23rd is 429 webmcp-admin", async () => {
      for (let i = 0; i < 22; i += 1) {
        expect((await get(h, {}, AGENT)).status).toBe(200);
      }

      const refused = await get(h, {}, AGENT);

      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'webmcp-admin',
      });
      expect(refused.headers['retry-after']).toBeDefined();
      expect(h.stored).toHaveLength(22);
      // Another admin's agent keeps its own budget.
      expect(
        (await get(h, {}, { ...AGENT, 'x-test-sub': 'admin-2' })).status,
      ).toBe(200);
    });

    it('limits every client to 60 reads a minute: the 61st is 429', async () => {
      for (let i = 0; i < 60; i += 1) {
        expect((await get(h)).status).toBe(200);
      }

      const refused = await get(h);

      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({ code: 'RATE_LIMITED' });
      expect(h.stored).toHaveLength(60);
    });
  });
});
