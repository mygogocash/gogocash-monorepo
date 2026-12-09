import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS, type AdminGeoScope } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  callLog,
  RECORDED_HQ_ADMIN,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { convertToTHB } from 'src/utils/helper';

import { PointController } from './point.controller';
import { PointService } from './point.service';
import { PointLedgerReadPort } from './point-ledger-read.port';
import { PointLedgerReadPostgresAdapter } from './point-ledger-read.postgres.adapter';
import { PointStorePort } from './point-store.port';
import { PostgresPointStoreAdapter } from './point-store.postgres.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestMediaWriteService } from './quest-media-write.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { TasksService } from './tasksService';
import {
  bootPgPointApp,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgConversion,
  insertPgOffer,
  insertPgPoint,
  insertPgQuests,
  insertPgUser,
  loggerErrorLog,
  loggerWarnLog,
  pgPointRecordedHttp,
  pgPointRecordedServiceCalls,
  truncatePgTables,
  withBrokenPgTable,
  type PgHttpServer,
} from './testing/postgres-point-recording-kit';

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return { ...actual, convertToTHB: jest.fn() };
});

type Row = Record<string, unknown>;
type Fixture = {
  quests?: Row[];
  offers?: Row[];
  users?: Row[];
  points?: Row[];
  conversions?: Row[];
};

const ROUTE_DIR = path.join(
  __dirname,
  '../test-support/recorded/point-quest-rank-lists',
);
const CALL_DIR = path.join(
  __dirname,
  '../test-support/recorded/point-quest-rank-lists-calls',
);

const oid = (suffix: string) =>
  new Types.ObjectId(`64030d${suffix.padStart(18, '0')}`);
const at = (iso: string) => new Date(iso);

function without<T extends Row>(row: T, key: string): T {
  const copy: Row = { ...row };
  delete copy[key];
  return copy as T;
}

const U1 = oid('201');
const U2 = oid('202');
const U3 = oid('203');
const U4 = oid('204');
const U5 = oid('205');
const U6 = oid('206');
const GONE = oid('298');
const UNKNOWN_MEMBER = oid('299');

function member(id: Types.ObjectId, name: string, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-${name}`,
    username: name,
    email: `${name}@gogocash.test`,
    country: 'TH',
    market: 'TH',
    disabled: false,
    createdAt: at('2026-10-01T03:00:00.000Z'),
    ...extra,
  };
}

const MEMBERS = [
  member(U1, 'member.one'),
  member(U2, 'member.two', { country: 'VN', market: 'VN' }),
  member(U3, 'member.three'),
  member(U4, 'member.four'),
  member(U5, 'member.five'),
  member(U6, 'member.six'),
];

const memberCaller = (id: Types.ObjectId | string) => ({
  sub: typeof id === 'string' ? id : id.toHexString(),
});
const HQ = RECORDED_HQ_ADMIN;
const THAILAND_TEAM = {
  ...RECORDED_HQ_ADMIN,
  role: 'viewer',
  scope: { kind: 'country', countryCodes: ['TH'] },
};
const NO_COUNTRY_TEAM = {
  ...RECORDED_HQ_ADMIN,
  role: 'viewer',
  scope: { kind: 'country', countryCodes: [] },
};
const PUBLIC: Row = {};

const NOVEMBER = ['2026-11-01', '2026-11-30'] as const;

function sale(
  n: number,
  userId: Types.ObjectId,
  amount: number,
  extra: Row = {},
): Row {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 8000 + n,
    user_id: userId,
    aff_sub1: `user_id:${userId.toHexString()}`,
    offer_name: 'Programme 1 - CPS',
    merchant_id: 301,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: amount,
    market: 'TH',
    datetime_conversion: at('2026-11-05T03:00:00.000Z'),
    createdAt: at('2026-11-05T03:00:00.000Z'),
    ...extra,
  };
}

const U1_SALES = [
  sale(1, U1, 1000),
  sale(2, U1, 250.5, {
    conversion_status: 'paid',
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  sale(3, U1, 120, { market: 'VN' }),
  sale(4, U1, 900, { datetime_conversion: at('2026-10-20T03:00:00.000Z') }),
  sale(5, U1, 900, { conversion_status: 'pending' }),
];

const U2_SALES = [
  sale(11, U2, 20, { currency: 'USD', market: 'VN' }),
  sale(12, U2, 100, { market: 'VN' }),
];

const U3_SALES = [
  sale(21, U3, 300),
  without(sale(22, U3, 60), 'user_id'),
  sale(23, U3, 40, { conversion_status: ' Approved ' }),
  sale(24, U3, 500, { currency: 'VND' }),
];

const GONE_SALES = [sale(31, GONE, 50)];

const U4_DECOYS = [
  sale(41, U4, 700, { conversion_status: 'pending' }),
  sale(42, U4, 700, { datetime_conversion: at('2026-10-31T16:59:59.000Z') }),
  sale(43, U4, 700, { datetime_conversion: at('2026-11-30T10:00:00.000Z') }),
  without(sale(44, U4, 700), 'user_id'),
  sale(45, U4, 700, { conversion_status: 'APPROVED' }),
];

const SALES = [
  ...U1_SALES,
  ...U2_SALES,
  ...U3_SALES,
  ...GONE_SALES,
  ...U4_DECOYS,
];

const SALE_WITHOUT_AFF_SUB1 = without(sale(51, U6, 10), 'aff_sub1');

const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

function offer(n: number, extra: Row = {}): Row {
  return {
    _id: oid(`3${String(n).padStart(2, '0')}`),
    offer_id: 1300 + n,
    merchant_id: 300 + n,
    offer_name: `Programme ${n} - CPS`,
    offer_name_display: `Recorded shop ${n}`,
    tracking_link: `https://track.gogocash.test/o/${n}`,
    extra_point: 1,
    status: 'active',
    disabled: false,
    countries_iso: ['TH'],
    countries: 'TH',
    ...extra,
  };
}

const OFFERS = [
  offer(1, { extra_point: 25 }),
  offer(2, { extra_point: 30 }),
  offer(3, { extra_point: 1 }),
];

function quest(suffix: string, extra: Row = {}): Row {
  return {
    _id: oid(`1${suffix}`),
    name: `Recorded quest ${suffix}`,
    quest_type: 'ggq',
    status: 'open',
    publication_status: 'published',
    reward_model: 'legacy_v1',
    start_date: NOV_START,
    end_date: NOV_END,
    rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
    tasks: [],
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

const LEGACY_GGQ = quest('01', {
  name: 'November GGQ',
  tasks: [
    {
      task_key: 't-shop-1',
      task_type: 'brand_purchase',
      offer: OFFERS[0]._id,
      offer_id: OFFERS[0].offer_id,
      merchant_id: OFFERS[0].merchant_id,
      points: 40,
      sort_order: 1,
      enabled: true,
    },
  ],
});

const TASK_GGQ = quest('02', {
  name: 'November task GGQ',
  reward_model: 'task_v2',
});
const TASK_GGQ_ID = (TASK_GGQ._id as Types.ObjectId).toHexString();

function ledgerRow(
  suffix: string,
  userId: Types.ObjectId,
  type: string,
  point: number,
  extra: Row = {},
): Row {
  return {
    _id: oid(`5${suffix}`),
    user_id: userId,
    type,
    point,
    conversion_id: null,
    action: 'purchase',
    createdAt: at('2026-11-03T03:00:00.000Z'),
    updatedAt: at('2026-11-03T03:00:00.000Z'),
    ...extra,
  };
}

function purchase(
  conversionId: number,
  merchantId: number,
  when = '2026-11-05T03:00:00.000Z',
): Row {
  return {
    _id: oid(`7${String(conversionId - 9000).padStart(2, '0')}`),
    conversion_id: conversionId,
    merchant_id: merchantId,
    offer_name: `Programme ${merchantId - 300} - CPS`,
    conversion_status: 'approved',
    currency: 'THB',
    datetime_conversion: at(when),
    createdAt: at(when),
  };
}

const PURCHASES = [
  purchase(9001, 301),
  purchase(9002, 302),
  purchase(9003, 302, '2026-11-12T03:00:00.000Z'),
  purchase(9004, 303),
  purchase(9005, 301),
  purchase(9006, 301, '2026-10-20T03:00:00.000Z'),
  purchase(9007, 301, '2026-11-30T10:00:00.000Z'),
  purchase(9008, 302),
];

const U2_SECOND_CREDIT = ledgerRow('03', U2, 'add', 30, {
  conversion_id: 9003,
});

const LEDGER: Row[] = [
  ledgerRow('01', U1, 'add', 280, { conversion_id: 9001 }),
  ledgerRow('02', U2, 'add', 150, { conversion_id: 9002 }),
  U2_SECOND_CREDIT,
  ledgerRow('04', U3, 'add', 100, { conversion_id: 9004 }),
  ledgerRow('11', U2, 'add', 10, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('12', U5, 'add', 60, {
    action: 'referral',
    createdAt: at('2026-11-08T03:00:00.000Z'),
  }),
  ledgerRow('21', U3, 'add', 15, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('22', U5, 'add', 20, {
    action: 'reward_quest_social_tiktok',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('23', U6, 'add', 80, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('31', U4, 'remove', 500, { conversion_id: 9005 }),
  ledgerRow('32', U4, 'add', 500, {
    conversion_id: 9005,
    action: 'purchase_balance_only',
  }),
  ledgerRow('33', U4, 'add', 500, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: `quest:${oid('199').toHexString()}:task:t1:user:${U4.toHexString()}`,
  }),
  ledgerRow('34', U4, 'add', 500, { conversion_id: 9006 }),
  ledgerRow('35', U4, 'add', 500, { conversion_id: 9007 }),
  ledgerRow('36', U4, 'add', 500, {
    action: 'referral',
    createdAt: at('2026-10-20T03:00:00.000Z'),
  }),
  ledgerRow('37', U4, 'remove', 500, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('38', U4, 'add', 500, {
    action: 'x_reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('39', U4, 'add', 500, {
    action: 'reward_quest_social',
    updatedAt: at('2026-10-20T03:00:00.000Z'),
  }),
  ledgerRow('41', GONE, 'add', 500, { conversion_id: 9008 }),
  ledgerRow('42', GONE, 'add', 500, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('43', GONE, 'add', 500, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
];

const taskKey = (task: string, who: string, id: string) =>
  `quest:${TASK_GGQ_ID}:task:${task}:${who}:${id}`;

const TASK_LEDGER: Row[] = [
  ledgerRow('51', U1, 'add', 50, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t1', 'user', U1.toHexString()),
  }),
  ledgerRow('52', U2, 'add', 30, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t3', 'user', U2.toHexString()),
  }),
  ledgerRow('53', U2, 'remove', 5, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t3', 'user', `${U2.toHexString()}:rev`),
  }),
  ledgerRow('54', U3, 'add', 10, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t4', 'referrer', U3.toHexString()),
  }),
  ledgerRow('55', U4, 'hold', 99, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t1', 'user', `${U4.toHexString()}:hold`),
  }),
];

const BOARD: Fixture = {
  quests: [LEGACY_GGQ],
  offers: OFFERS,
  users: MEMBERS,
  points: LEDGER,
  conversions: PURCHASES,
};

const TASK_BOARD: Fixture = {
  ...BOARD,
  quests: [TASK_GGQ],
  points: [...LEDGER, ...TASK_LEDGER],
};

const PROJECTED_ROWS = [
  {
    _id: U2,
    user_id: U2,
    username: 'member.two',
    email: 'member.two@gogocash.test',
    point: 77,
  },
  {
    _id: U1,
    user_id: U1,
    username: 'member.one',
    email: 'member.one@gogocash.test',
    point: 70,
  },
];

const USD_RATE = 35;
const fx = convertToTHB as jest.MockedFunction<typeof convertToTHB>;

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const range = ([start, end]: readonly [string, string]) => `/${start}/${end}`;
const SALE_BOARD = (dates = range(NOVEMBER)) =>
  get(`/point/quest-list${dates}`);
const MY_PLACE = (dates = range(NOVEMBER)) =>
  get(`/point/my-quest-list${dates}`);
const PUBLIC_BOARD = (dates = range(NOVEMBER)) =>
  get(`/point/check-points${dates}`);

describePgPointRecorded(
  'point.service quest rank lists PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let httpServer: () => PgHttpServer;
    let closeApp: () => Promise<void>;
    let pointService: PointService;

    const caller: Row = {};
    let projectionServes = false;
    let rateAvailable = true;
    const scoringCalls = callLog();
    const fxCalls = callLog();

    const questId = (row: unknown) => String((row as { _id?: unknown })._id);

    const scoringStandIn = {
      shouldServeProjection(row: unknown) {
        scoringCalls.record('shouldServeProjection', questId(row));
        return projectionServes;
      },
      async leaderboard(row: unknown, userId?: string) {
        scoringCalls.record(
          'leaderboard',
          questId(row),
          userId === undefined ? '<no member>' : userId,
        );
        return PROJECTED_ROWS.map((projected) => ({ ...projected }));
      },
      publicMetadata(row: unknown) {
        scoringCalls.record('publicMetadata', questId(row));
        return undefined;
      },
    };

    const effects: Record<string, EffectSource> = {
      QuestProvisionalScoreReadService: scoringCalls.source,
      convertToTHB: fxCalls.source,
      warnings: loggerWarnLog(),
      errors: loggerErrorLog(),
    };

    const normalizeEffect = (key: string, recorded: unknown, live: unknown) => {
      if (key !== 'errors') return { recorded, live };
      const recErrs = [...((recorded as string[]) ?? [])];
      const liveErrs = [...((live as string[]) ?? [])];
      for (let i = 0; i < liveErrs.length; i += 1) {
        if (
          liveErrs[i].includes('division by zero') ||
          liveErrs[i].includes('a statement on the test database failed')
        ) {
          const matchIdx = recErrs.findIndex((r) =>
            r.includes("can't $divide by zero"),
          );
          if (matchIdx >= 0) {
            liveErrs[i] = recErrs[matchIdx];
          }
        }
      }
      return { recorded: recErrs, live: liveErrs };
    };

    const replay = pgPointRecordedHttp(() => httpServer(), ROUTE_DIR, {
      effects,
      normalizeRecordedEffect: normalizeEffect,
    });

    const replayCall = pgPointRecordedServiceCalls(CALL_DIR, { effects });

    beforeAll(async () => {
      fx.mockImplementation(async (currency: string, amount: number) => {
        fxCalls.record('convertToTHB', currency, amount);
        return rateAvailable
          ? { amount: amount * USD_RATE, exchangeRate: USD_RATE }
          : { amount: null, exchangeRate: null };
      });

      @Module({
        controllers: [PointController],
        providers: [
          PointService,
          {
            provide: PointLedgerReadPort,
            inject: [POSTGRES_POOL],
            useFactory: (pgPool: Pool) =>
              new PointLedgerReadPostgresAdapter(
                pgPool,
                process.env.POSTGRES_SCHEMA,
              ),
          },
          {
            provide: PointStorePort,
            inject: [POSTGRES_POOL],
            useFactory: (pgPool: Pool) =>
              new PostgresPointStoreAdapter(
                pgPool,
                process.env.POSTGRES_SCHEMA,
              ),
          },
          AdminActivityService,
          {
            provide: AdminActivityPort,
            inject: [POSTGRES_POOL],
            useFactory: (pgPool: Pool) =>
              new PostgresAdminActivityAdapter(
                pgPool,
                process.env.POSTGRES_SCHEMA,
              ),
          },
          {
            provide: AdminScopeService,
            useValue: {
              resolveFromRequest: async (req: {
                user?: { scope?: AdminGeoScope };
              }) => {
                const scope = req.user?.scope;
                if (scope?.kind === 'country') {
                  return { scope, countrySet: scope.countryCodes ?? [] };
                }
                return HQ_ACCESS;
              },
            },
          },
          {
            provide: AnalyticsService,
            useValue: { capture: async () => undefined },
          },
          {
            provide: QuestProvisionalScoreReadService,
            useValue: scoringStandIn,
          },
          { provide: QuestMediaWriteService, useValue: {} },
          { provide: QuestEconomicMutationPolicy, useValue: {} },
          { provide: TasksService, useValue: {} },
          { provide: QuestMediaQaService, useValue: {} },
          { provide: QuestTaskCatalogService, useValue: {} },
          { provide: QuestRevisionService, useValue: {} },
          { provide: ReferralProgrammeService, useValue: {} },
        ],
      })
      class PointQuestRankListsPgModule {}

      const booted = await bootPgPointApp({
        label: 'qranklists',
        modules: [PointQuestRankListsPgModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
      });
      server = booted.server;
      pool = booted.pool;
      schema = booted.schema;
      httpServer = () => booted.app.getHttpServer();
      closeApp = booted.close;
      pointService = booted.moduleRef.get(PointService);
    });

    afterAll(async () => {
      try {
        checkEveryStepReplayed(replay.unreplayed(), ROUTE_DIR, jestRunFilter());
        checkEveryStepReplayed(
          replayCall.unreplayed(),
          CALL_DIR,
          jestRunFilter(),
        );
      } finally {
        await closeApp?.();
        await server?.stop();
      }
    });

    beforeEach(() => {
      freezePgPointClock();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function resetTo(fixture: Fixture): Promise<void> {
      await truncatePgTables(pool, schema, [
        'points',
        'conversions',
        'quests',
        'offers',
        'users',
      ]);
      for (const o of fixture.offers ?? []) {
        await insertPgOffer(pool, schema, o);
      }
      if (fixture.quests?.length) {
        await insertPgQuests(pool, schema, fixture.quests);
      }
      for (const u of fixture.users ?? []) {
        await insertPgUser(pool, schema, u);
      }
      for (const p of fixture.points ?? []) {
        await insertPgPoint(pool, schema, p);
      }
      for (const c of fixture.conversions ?? []) {
        await insertPgConversion(pool, schema, c);
      }
      (
        pointService as unknown as { questRangeBoards: Map<string, unknown> }
      ).questRangeBoards.clear();
    }

    type Fault = (fn: () => Promise<void>) => Promise<void>;

    const refuseReads =
      (tableName: string): Fault =>
      (fn) =>
        withBrokenPgTable(pool, schema, tableName, fn);

    const serveFromProjection: Fault = async (fn) => {
      projectionServes = true;
      try {
        await fn();
      } finally {
        projectionServes = false;
      }
    };

    const noUsdRate: Fault = async (fn) => {
      rateAvailable = false;
      try {
        await fn();
      } finally {
        rateAvailable = true;
      }
    };

    type RouteStep = {
      name: string;
      fixture: Fixture;
      caller: Row;
      request: RecordedRequest;
      fault?: Fault;
    };

    const ROUTE_STEPS: RouteStep[] = [
      {
        name: '01-sale-board-ranks-members-by-thb-value',
        fixture: { users: MEMBERS, conversions: SALES },
        caller: HQ,
        request: SALE_BOARD(),
      },
      {
        name: '01a-sale-board-of-one-member-in-wire-order',
        fixture: { users: MEMBERS, conversions: U1_SALES },
        caller: HQ,
        request: SALE_BOARD(),
      },
      {
        name: '02-sale-board-for-a-country-team-lists-its-market',
        fixture: { users: MEMBERS, conversions: SALES },
        caller: THAILAND_TEAM,
        request: SALE_BOARD(),
      },
      {
        name: '03-sale-board-for-a-team-with-no-country-reads-nothing',
        fixture: { users: MEMBERS, conversions: SALES },
        caller: NO_COUNTRY_TEAM,
        request: SALE_BOARD(),
      },
      {
        name: '04-sale-board-with-no-usd-rate-counts-the-usd-sale-as-nothing',
        fixture: { users: MEMBERS, conversions: [...U1_SALES, ...U2_SALES] },
        caller: HQ,
        request: SALE_BOARD(),
        fault: noUsdRate,
      },
      {
        name: '05-sale-board-with-a-listed-sale-without-aff-sub1-fails',
        fixture: { users: MEMBERS, conversions: [SALE_WITHOUT_AFF_SUB1] },
        caller: HQ,
        request: SALE_BOARD(),
      },
      {
        name: '06-sale-board-of-a-range-with-no-sales-is-empty',
        fixture: { users: MEMBERS, conversions: SALES },
        caller: HQ,
        request: SALE_BOARD(range(['2026-09-01', '2026-09-30'])),
      },
      {
        name: '07-conversion-store-refuses-the-sale-board',
        fixture: { users: MEMBERS },
        caller: HQ,
        request: SALE_BOARD(),
        fault: refuseReads('conversions'),
      },
      {
        name: '10-my-place-on-the-legacy-board-with-the-300-bonus',
        fixture: BOARD,
        caller: memberCaller(U1),
        request: MY_PLACE(),
      },
      {
        name: '11-my-place-from-referral-and-social-points-only',
        fixture: BOARD,
        caller: memberCaller(U5),
        request: MY_PLACE(),
      },
      {
        name: '12-my-place-from-social-points-only-loses-a-tie-by-id',
        fixture: BOARD,
        caller: memberCaller(U6),
        request: MY_PLACE(),
      },
      {
        name: '13-my-place-off-the-board-is-rank-0',
        fixture: BOARD,
        caller: memberCaller(U4),
        request: MY_PLACE(),
      },
      {
        name: '14-my-place-for-an-unknown-member',
        fixture: BOARD,
        caller: memberCaller(UNKNOWN_MEMBER),
        request: MY_PLACE(),
      },
      {
        name: '15-my-place-for-a-caller-id-that-is-not-an-id',
        fixture: BOARD,
        caller: memberCaller('not-a-member-id'),
        request: MY_PLACE(),
      },
      {
        name: '16-my-place-of-a-range-longer-than-allowed',
        fixture: BOARD,
        caller: memberCaller(U1),
        request: MY_PLACE(range(['2026-09-01', '2026-11-30'])),
      },
      {
        name: '17-my-place-with-no-covering-quest-prices-from-offers',
        fixture: { ...BOARD, quests: [] },
        caller: memberCaller(U1),
        request: MY_PLACE(),
      },
      {
        name: '18-my-place-on-a-covering-task-quest-from-its-ledger',
        fixture: TASK_BOARD,
        caller: memberCaller(U2),
        request: MY_PLACE(),
      },
      {
        name: '19-my-place-served-from-the-live-projection',
        fixture: BOARD,
        caller: memberCaller(U1),
        request: MY_PLACE(),
        fault: serveFromProjection,
      },
      {
        name: '20-point-store-refuses-my-place',
        fixture: { ...BOARD, points: [] },
        caller: memberCaller(U1),
        request: MY_PLACE(),
        fault: refuseReads('points'),
      },
      {
        name: '21-public-board-of-the-legacy-quest',
        fixture: BOARD,
        caller: PUBLIC,
        request: PUBLIC_BOARD(),
      },
      {
        name: '22-public-board-of-the-task-quest',
        fixture: TASK_BOARD,
        caller: PUBLIC,
        request: PUBLIC_BOARD(),
      },
      {
        name: '23-public-board-of-dates-that-are-not-days-reads-nothing',
        fixture: BOARD,
        caller: PUBLIC,
        request: PUBLIC_BOARD('/2026-11-01/2026-11-31'),
      },
      {
        name: '24-public-board-ending-before-it-starts-reads-nothing',
        fixture: BOARD,
        caller: PUBLIC,
        request: PUBLIC_BOARD('/2026-11-30/2026-11-01'),
      },
    ];

    type CallStep = {
      name: string;
      fixture: Fixture;
      call: { method: string; args: unknown[] };
      fault?: Fault;
    };

    const CALL_STEPS: CallStep[] = [
      {
        name: 'c01-my-sale-rank-for-a-member',
        fixture: { users: MEMBERS, conversions: SALES },
        call: {
          method: 'getMyQuestRankList',
          args: [U3.toHexString(), ...NOVEMBER],
        },
      },
      {
        name: 'c02-my-sale-rank-for-a-member-with-no-sales',
        fixture: { users: MEMBERS, conversions: SALES },
        call: {
          method: 'getMyQuestRankList',
          args: [U5.toHexString(), ...NOVEMBER],
        },
      },
      {
        name: 'c03-my-sale-rank-for-an-unknown-member',
        fixture: { users: MEMBERS, conversions: SALES },
        call: {
          method: 'getMyQuestRankList',
          args: [UNKNOWN_MEMBER.toHexString(), ...NOVEMBER],
        },
      },
      {
        name: 'c04-points-board-for-one-member-keeps-others-referral-and-social',
        fixture: BOARD,
        call: {
          method: 'getQuestRankListOfPoint',
          args: [...NOVEMBER, U1.toHexString()],
        },
      },
      {
        name: 'c05-task-board-for-one-member',
        fixture: TASK_BOARD,
        call: {
          method: 'getQuestRankListOfPoint',
          args: [...NOVEMBER, U2.toHexString()],
        },
      },
      {
        name: 'c06-points-board-for-a-member-off-the-task-board',
        fixture: TASK_BOARD,
        call: {
          method: 'getQuestRankListOfPoint',
          args: [...NOVEMBER, U5.toHexString()],
        },
      },
      {
        name: 'c07-points-board-takes-a-range-the-routes-refuse',
        fixture: {
          ...BOARD,
          quests: [],
          points: LEDGER.filter((row) => row !== U2_SECOND_CREDIT),
        },
        call: {
          method: 'getQuestRankListOfPoint',
          args: ['2026-09-01', '2026-11-30'],
        },
      },
    ];

    describe('routes', () => {
      it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          for (const key of Object.keys(caller)) delete caller[key];
          Object.assign(caller, step.caller);
          if (step.fault) {
            await step.fault(() => replay(name, step.request));
          } else {
            await replay(name, step.request);
          }
        },
      );
    });

    describe('service calls no route reaches', () => {
      it.each(CALL_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          const run = () => {
            const service = pointService as unknown as Record<
              string,
              (...args: unknown[]) => Promise<unknown>
            >;
            return replayCall(name, step.call, async () => {
              try {
                return {
                  outcome: 'returned',
                  value: JSON.parse(
                    JSON.stringify(
                      await service[step.call.method](...step.call.args),
                    ) ?? 'null',
                  ) as unknown,
                };
              } catch (error) {
                return {
                  outcome: 'threw',
                  name: error instanceof Error ? error.name : 'unknown',
                  message:
                    error instanceof Error ? error.message : String(error),
                  status: (error as { status?: unknown }).status ?? null,
                };
              }
            });
          };
          if (step.fault) {
            await step.fault(run);
          } else {
            await run();
          }
        },
      );
    });
  },
);
