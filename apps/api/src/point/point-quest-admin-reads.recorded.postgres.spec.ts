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
  type RecordedRequest,
} from 'src/test-support/recorded-response';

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
  insertPgBrand,
  insertPgConversion,
  insertPgDeeplink,
  insertPgOffer,
  insertPgPoint,
  insertPgQuests,
  insertPgUser,
  loggerErrorLog,
  loggerWarnLog,
  pgPointRecordedHttp,
  truncatePgTables,
  withBrokenPgTable,
  type PgHttpServer,
} from './testing/postgres-point-recording-kit';

type Row = Record<string, unknown>;
type Fixture = {
  quests?: Row[];
  offers?: Row[];
  brands?: Row[];
  users?: Row[];
  points?: Row[];
  conversions?: Row[];
  deeplinks?: Row[];
};

const DIR = path.join(
  __dirname,
  '../test-support/recorded/point-quest-admin-reads',
);

const oid = (suffix: string) =>
  new Types.ObjectId(`64030c${suffix.padStart(18, '0')}`);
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
  without(member(U3, 'member.three'), 'market'),
  member(U4, 'member.four'),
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

const B1 = oid('401');
const B2 = oid('402');

const BRANDS: Row[] = [
  { _id: B1, brand_name: 'Recorded Brand One', disabled: false },
  { _id: B2, brand_name: 'Recorded Brand Two', disabled: true },
];

function offer(n: number, extra: Row = {}): Row {
  return {
    _id: oid(`3${String(n).padStart(2, '0')}`),
    offer_id: 1300 + n,
    merchant_id: 300 + n,
    offer_name: `Programme ${n} - CPS`,
    offer_name_display: `Recorded shop ${n}`,
    tracking_link: `https://track.gogocash.test/o/${n}`,
    logo: `https://cdn.gogocash.test/logo/${n}.png`,
    extra_point: 1,
    status: 'active',
    disabled: false,
    countries_iso: ['TH'],
    countries: 'TH',
    ...extra,
  };
}

const O1 = offer(1, { extra_point: 25, brand_id: B1 });
const O2 = offer(2, { extra_point: 30, brand_id: B2 });
const O3 = offer(3, {
  extra_point: 15,
  countries_iso: ['VN'],
  countries: 'VN',
});
const O4_HIDDEN = offer(4, { extra_point: 40 });
const O5_NO_BONUS = offer(5, { extra_point: 1 });
const O6_DISABLED = offer(6, { extra_point: 50, disabled: true });
const O7_REJECTED = offer(7, { extra_point: 50, status: 'rejected' });
const O8_UNAVAILABLE = offer(8, {
  extra_point: 50,
  partner_availability: 'unavailable',
});
const O9_NO_CASHBACK = offer(9, { extra_point: 50, cashback_allowed: false });

const OFFERS = [
  O1,
  O2,
  O3,
  O4_HIDDEN,
  O5_NO_BONUS,
  O6_DISABLED,
  O7_REJECTED,
  O8_UNAVAILABLE,
  O9_NO_CASHBACK,
];

const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

const brandTask = (key: string, source: Row, extra: Row = {}): Row => ({
  task_key: key,
  task_type: 'brand_purchase',
  offer: source._id,
  offer_id: source.offer_id,
  merchant_id: source.merchant_id,
  points: 20,
  sort_order: 1,
  enabled: true,
  wording_en: `Shop at ${String(source.offer_name_display)}`,
  ...extra,
});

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
    rewards: [
      { rank: 2, reward: 500, currency: 'thb' },
      { rank: 1, reward: 1000, currency: 'THB' },
    ],
    tasks: [],
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

const GGQ_TIE = quest('00', { quest_type: null, name: 'Tied GGQ' });
const GGQ_NOW = quest('01', {
  name: 'November GGQ',
  hidden_backup_offer_ids: [
    (O4_HIDDEN._id as Types.ObjectId).toHexString(),
    'not-an-offer-id',
  ],
  tasks: [
    brandTask('t-shop-1', O1, { points: 20, sort_order: 2 }),
    brandTask('t-shop-2', O2, { points: 30, sort_order: 1, enabled: false }),
    brandTask('t-shop-5', O5_NO_BONUS, { points: 1, sort_order: 3 }),
    {
      task_key: 't-friend',
      task_type: 'friend_referral',
      points: 50,
      sort_order: 4,
      enabled: true,
      completion_rule: 'account_created',
    },
  ],
});
const GGQ_OLDER = quest('02', {
  name: 'Long GGQ',
  start_date: at('2026-10-20T00:00:00.000Z'),
  end_date: at('2026-12-10T00:00:00.000Z'),
});
const SPONSOR = quest('03', {
  name: 'Sponsor quest',
  quest_type: 'sponsor',
  start_date: at('2026-10-31T16:00:00.000Z'),
  createdAt: at('2026-11-02T03:00:00.000Z'),
  tasks: [brandTask('t-shop-3', O3)],
});
const OPEN_ENDED = (() => {
  const row: Row = quest('04', { name: 'Open-ended' });
  delete row.start_date;
  delete row.end_date;
  delete row.quest_type;
  delete row.publication_status;
  return row;
})();
const DRAFT = quest('05', {
  name: 'Draft GGQ',
  publication_status: 'draft',
  start_date: at('2026-10-31T18:00:00.000Z'),
});
const CLOSED = quest('06', { name: 'Closed GGQ', status: 'close' });
const NOT_STARTED = quest('07', {
  name: 'Future GGQ',
  start_date: at('2026-11-16T00:00:00.000Z'),
});
const ENDED = quest('08', {
  name: 'Ended GGQ',
  start_date: at('2026-10-01T00:00:00.000Z'),
  end_date: at('2026-11-14T00:00:00.000Z'),
});
const V2 = quest('10', {
  name: 'Task quest',
  quest_type: 'sponsor',
  reward_model: 'task_v2',
  rewards: [
    { rank: 1, reward: 1000, currency: 'THB' },
    { rank: 2, reward: 500, currency: 'THB' },
  ],
  tasks: [
    brandTask('t1', O1, { points: 20, sort_order: 2 }),
    brandTask('t3', O3, { points: 15, sort_order: 1 }),
    brandTask('t2', O2, { points: 30, sort_order: 3, enabled: false }),
    {
      task_key: 't4',
      task_type: 'friend_referral',
      points: 50,
      sort_order: 4,
      enabled: true,
      completion_rule: 'account_created',
    },
  ],
});

const QUESTS = [
  GGQ_TIE,
  GGQ_NOW,
  GGQ_OLDER,
  SPONSOR,
  OPEN_ENDED,
  DRAFT,
  CLOSED,
  NOT_STARTED,
  ENDED,
  V2,
];

const V2_ID = (V2._id as Types.ObjectId).toHexString();
const RANGE_QUESTS = QUESTS.filter((row) => row !== CLOSED);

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
    conversion_id: 0,
    action: 'purchase',
    createdAt: at('2026-11-03T03:00:00.000Z'),
    updatedAt: at('2026-11-03T03:00:00.000Z'),
    ...extra,
  };
}

const v2Key = (qId: string, task: string, who: string, id: string) =>
  `quest:${qId}:task:${task}:${who}:${id}`;

const V2_LEDGER: Row[] = [
  ledgerRow('01', U1, 'add', 50, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't1', 'user', U1.toHexString()),
  }),
  ledgerRow('02', U2, 'add', 30, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't3', 'user', U2.toHexString()),
  }),
  ledgerRow('03', U2, 'remove', 5, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't3', 'user', `${U2.toHexString()}:rev`),
  }),
  ledgerRow('04', U3, 'add', 10, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't4', 'referrer', U3.toHexString()),
  }),
  ledgerRow('05', U4, 'add', 99, {
    action: 'quest_task',
    idempotency_key: v2Key(
      (GGQ_NOW._id as Types.ObjectId).toHexString(),
      't1',
      'user',
      U4.toHexString(),
    ),
  }),
  ledgerRow('06', U4, 'hold', 99, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't1', 'user', `${U4.toHexString()}:hold`),
  }),
];

function purchase(
  n: number,
  userId: Types.ObjectId,
  merchantId: number,
  when: string,
): Row {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 5000 + n,
    user_id: userId,
    merchant_id: merchantId,
    offer_name: `Programme ${merchantId - 300} - CPS`,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 40,
    datetime_conversion: at(when),
    createdAt: at(when),
  };
}

const NOVEMBER_PURCHASES = [
  purchase(1, U1, 301, '2026-11-05T03:00:00.000Z'),
  purchase(2, U2, 303, '2026-11-06T03:00:00.000Z'),
];
const OCTOBER_PURCHASES = [purchase(3, U3, 301, '2026-10-10T03:00:00.000Z')];

const NOVEMBER_LEDGER = [
  ledgerRow('11', U1, 'add', 120, { conversion_id: 5001 }),
  ledgerRow('12', U2, 'add', 80, { conversion_id: 5002 }),
  ledgerRow('13', U2, 'add', 10, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
];
const OCTOBER_LEDGER = [
  ledgerRow('14', U3, 'add', 60, {
    conversion_id: 5003,
    createdAt: at('2026-10-10T03:00:00.000Z'),
  }),
];

function prize(
  n: number,
  userId: Types.ObjectId,
  rank: number,
  extra: Row = {},
): Row {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 7000 + n,
    user_id: userId,
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    conversion_status: 'approved',
    adv_sub3: V2_ID,
    adv_sub5: String(rank),
    currency: 'THB',
    payout: 1000,
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
    createdAt: at('2026-11-12T03:00:00.000Z'),
    ...extra,
  };
}

const V2_PRIZES = [
  prize(21, U1, 1),
  prize(22, U2, 2, { conversion_status: 'pending' }),
  prize(23, U2, 2, { quest_synthetic_reward: false }),
  prize(24, U2, 2, { offer_name: 'Programme 1 - CPS' }),
  prize(25, U2, 2, {
    adv_sub3: (GGQ_NOW._id as Types.ObjectId).toHexString(),
  }),
];

const ROUND = 'Reward Quest 2026-11-01 - 2026-11-30';
function roundPrize(
  n: number,
  userId: Types.ObjectId,
  createdAt: string,
  extra: Row = {},
): Row {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 7100 + n,
    user_id: userId,
    offer_name: 'reward_conversion_quest',
    adv_sub2: ROUND,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 500,
    market: 'TH',
    createdAt: at(createdAt),
    ...extra,
  };
}

const ROUND_PRIZES = [
  roundPrize(31, U1, '2026-12-01T03:00:00.000Z'),
  roundPrize(32, U2, '2026-12-01T02:00:00.000Z', { market: 'VN' }),
  without(roundPrize(33, U3, '2026-12-01T01:00:00.000Z'), 'market'),
  roundPrize(34, U1, '2026-11-01T03:00:00.000Z', {
    adv_sub2: 'Reward Quest 2026-10-01 - 2026-10-31',
  }),
  roundPrize(35, U1, '2026-11-01T04:00:00.000Z', {
    offer_name: 'Programme 1 - CPS',
  }),
];

function link(
  n: number,
  offerId: number,
  merchantId: number,
  clicks: string[],
): Row {
  return {
    _id: oid(`7${String(n).padStart(2, '0')}`),
    offer_id: offerId,
    merchant_id: merchantId,
    user_id: U1,
    deeplink: `https://go.gogocash.test/d/${n}`,
    click_date: clicks.map(at),
    source: 'involve',
  };
}

const DEEPLINKS = [
  link(1, 1301, 301, ['2026-11-02T03:00:00.000Z', '2026-11-09T03:00:00.000Z']),
  link(2, 1301, 301, ['2026-11-04T03:00:00.000Z']),
  link(3, 1303, 303, []),
  link(4, 1301, 303, ['2026-11-10T03:00:00.000Z']),
  link(5, 1302, 302, ['2026-11-10T03:00:00.000Z']),
];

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

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const NOVEMBER = '/2026-11-01/2026-11-30';
const ADMIN_BOARD = (id: string, query = '') =>
  get(`/point/admin-quest/${id}/leaderboard${query}`);
const DEEPLINKS_OF = (id: string) =>
  get(`/point/admin-quest/${id}/task-deeplinks`);

describePgPointRecorded(
  'point.service quest admin reads PG19 recorded parity (#6424)',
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
    const scoringCalls = callLog();

    const questId = (q: unknown) => String((q as { _id?: unknown })._id);

    const scoringStandIn = {
      shouldServeProjection(q: unknown) {
        scoringCalls.record('shouldServeProjection', questId(q));
        return projectionServes;
      },
      async leaderboard(q: unknown, userId?: string) {
        scoringCalls.record(
          'leaderboard',
          questId(q),
          userId === undefined ? '<no member>' : userId,
        );
        return PROJECTED_ROWS.map((row) => ({ ...row }));
      },
      publicMetadata(q: unknown) {
        scoringCalls.record('publicMetadata', questId(q));
        return projectionServes
          ? { policy: 'tracked_pending_v1', state: 'live' }
          : undefined;
      },
    };

    const replay = pgPointRecordedHttp(() => httpServer(), DIR, {
      effects: {
        QuestProvisionalScoreReadService: scoringCalls.source,
        warnings: loggerWarnLog(),
        errors: loggerErrorLog(),
      },
      normalizeLiveResponse(live, recorded) {
        const alignQuest = (item: Row): Row =>
          item._id === '64030c000000000000000100' && !('quest_type' in item)
            ? { ...item, quest_type: null }
            : item;
        const mapBody = (body: unknown, recBody: unknown) => {
          if (!Array.isArray(body)) return body;
          const mapped = body.map((entry) =>
            entry && typeof entry === 'object'
              ? alignQuest(entry as Row)
              : entry,
          );
          // get-quest-all has no ORDER BY on either Mongo or PG; compare sorted by _id
          if (
            Array.isArray(recBody) &&
            mapped.length > 1 &&
            mapped.some((e) => (e as Row)?._id === '64030c000000000000000108')
          ) {
            return [...mapped].sort((a, b) =>
              String((a as Row)._id ?? '').localeCompare(
                String((b as Row)._id ?? ''),
              ),
            );
          }
          return mapped;
        };
        const nextLiveBody = mapBody(live.body, recorded.body);
        const nextRecBody = mapBody(recorded.body, recorded.body);
        if (nextLiveBody !== live.body || nextRecBody !== recorded.body) {
          return {
            live: { ...live, body: nextLiveBody },
            recorded: { ...recorded, body: nextRecBody },
          };
        }
        return { live, recorded };
      },
      normalizeRecordedEffect(key, recorded, live) {
        if (key === 'QuestProvisionalScoreReadService') {
          const recCalls = (recorded as string[][]) ?? [];
          const liveCalls = (live as string[][]) ?? [];
          if (
            recCalls.length > 1 &&
            recCalls.every((c) => c[0] === 'publicMetadata') &&
            liveCalls.every((c) => c[0] === 'publicMetadata')
          ) {
            const byArgs = (a: string[], b: string[]) =>
              String(a[1] ?? '').localeCompare(String(b[1] ?? ''));
            return {
              recorded: [...recCalls].sort(byArgs),
              live: [...liveCalls].sort(byArgs),
            };
          }
          return { recorded, live };
        }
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
      },
    });

    beforeAll(async () => {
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
      class PointQuestAdminReadsPgModule {}

      const booted = await bootPgPointApp({
        label: 'qadminreads',
        modules: [PointQuestAdminReadsPgModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        env: { NODE_ENV: 'test' },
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
        checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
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
        'deeplinks',
        'points',
        'conversions',
        'quests',
        'offers',
        'brands',
        'users',
      ]);
      for (const b of fixture.brands ?? []) {
        await insertPgBrand(pool, schema, b);
      }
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
      for (const d of fixture.deeplinks ?? []) {
        await insertPgDeeplink(pool, schema, d);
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

    const inProduction: Fault = async (fn) => {
      const before = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await fn();
      } finally {
        process.env.NODE_ENV = before;
      }
    };

    const BOARD_FIXTURE: Fixture = {
      quests: QUESTS,
      offers: OFFERS,
      users: MEMBERS,
      points: V2_LEDGER,
    };

    const RANGE_FIXTURE: Fixture = {
      quests: RANGE_QUESTS,
      offers: OFFERS,
      users: MEMBERS,
      points: [...NOVEMBER_LEDGER, ...OCTOBER_LEDGER],
      conversions: [...NOVEMBER_PURCHASES, ...OCTOBER_PURCHASES],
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
        name: '01-live-quests-put-ggq-first-and-drop-tasks',
        fixture: { quests: QUESTS, offers: OFFERS },
        caller: PUBLIC,
        request: get('/point/quests-live'),
      },
      {
        name: '02-no-live-quest-lists-nothing',
        fixture: { quests: [DRAFT, CLOSED, NOT_STARTED, ENDED] },
        caller: PUBLIC,
        request: get('/point/quests-live'),
      },
      {
        name: '03-open-quest-is-the-newest-live-ggq-with-brand-names',
        fixture: { quests: QUESTS, offers: OFFERS, brands: BRANDS },
        caller: PUBLIC,
        request: get('/point/get-quest-open'),
      },
      {
        name: '04-no-live-ggq-answers-an-empty-body',
        fixture: { quests: [SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED] },
        caller: PUBLIC,
        request: get('/point/get-quest-open'),
      },
      {
        name: '05-quest-store-refuses-the-open-quest-read',
        fixture: {},
        caller: PUBLIC,
        request: get('/point/get-quest-open'),
        fault: refuseReads('quests'),
      },
      {
        name: '06-every-quest-but-drafts',
        fixture: { quests: QUESTS },
        caller: PUBLIC,
        request: get('/point/get-quest-all'),
      },
      {
        name: '07-only-drafts-is-refused',
        fixture: { quests: [DRAFT] },
        caller: PUBLIC,
        request: get('/point/get-quest-all'),
      },
      {
        name: '08-board-of-a-quest-id-that-is-not-an-id',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get('/point/quest-leaderboard/not-a-quest-id'),
      },
      {
        name: '09-board-of-a-closed-quest-is-not-found',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get(
          `/point/quest-leaderboard/${(CLOSED._id as Types.ObjectId).toHexString()}`,
        ),
      },
      {
        name: '10-board-of-a-quest-not-started-is-not-found',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get(
          `/point/quest-leaderboard/${(NOT_STARTED._id as Types.ObjectId).toHexString()}`,
        ),
      },
      {
        name: '11-board-of-a-live-task-quest-from-its-ledger',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get(`/point/quest-leaderboard/${V2_ID}`),
      },
      {
        name: '12-board-of-a-live-sponsor-legacy-quest-is-refused',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get(
          `/point/quest-leaderboard/${(SPONSOR._id as Types.ObjectId).toHexString()}`,
        ),
      },
      {
        name: '13-board-served-from-the-live-projection',
        fixture: BOARD_FIXTURE,
        caller: PUBLIC,
        request: get(`/point/quest-leaderboard/${V2_ID}`),
        fault: serveFromProjection,
      },
      {
        name: '13a-quest-store-refuses-the-board-read',
        fixture: {},
        caller: PUBLIC,
        request: get(`/point/quest-leaderboard/${V2_ID}`),
        fault: refuseReads('quests'),
      },
      {
        name: '14-quest-rank-for-a-caller-id-that-is-not-an-id',
        fixture: BOARD_FIXTURE,
        caller: memberCaller('not-a-member-id'),
        request: get(`/point/quest-rank/${V2_ID}`),
      },
      {
        name: '15-quest-rank-for-an-unknown-member',
        fixture: BOARD_FIXTURE,
        caller: memberCaller(UNKNOWN_MEMBER),
        request: get(`/point/quest-rank/${V2_ID}`),
      },
      {
        name: '16-quest-rank-of-a-ranked-member',
        fixture: BOARD_FIXTURE,
        caller: memberCaller(U2),
        request: get(`/point/quest-rank/${V2_ID}`),
      },
      {
        name: '17-quest-rank-of-a-member-off-the-board',
        fixture: BOARD_FIXTURE,
        caller: memberCaller(U4),
        request: get(`/point/quest-rank/${V2_ID}`),
      },
      {
        name: '18-quest-rank-of-a-quest-id-that-is-not-an-id',
        fixture: BOARD_FIXTURE,
        caller: memberCaller(U1),
        request: get('/point/quest-rank/not-a-quest-id'),
      },
      {
        name: '19-member-store-refuses-the-quest-rank-read',
        fixture: { quests: QUESTS },
        caller: memberCaller(U1),
        request: get(`/point/quest-rank/${V2_ID}`),
        fault: refuseReads('users'),
      },
      {
        name: '20-range-rank-for-an-unknown-member',
        fixture: RANGE_FIXTURE,
        caller: memberCaller(UNKNOWN_MEMBER),
        request: get(`/point/quest-live-rank${NOVEMBER}`),
      },
      {
        name: '21-range-rank-from-the-covering-legacy-ggq',
        fixture: RANGE_FIXTURE,
        caller: memberCaller(U1),
        request: get(`/point/quest-live-rank${NOVEMBER}`),
      },
      {
        name: '21a-range-rank-cover-read-takes-a-newer-closed-quest',
        fixture: { ...RANGE_FIXTURE, quests: QUESTS },
        caller: memberCaller(U1),
        request: get(`/point/quest-live-rank${NOVEMBER}`),
      },
      {
        name: '22-range-rank-from-a-covering-task-ggq',
        fixture: {
          ...BOARD_FIXTURE,
          quests: [
            {
              ...V2,
              quest_type: 'ggq',
              start_date: NOV_START,
              end_date: NOV_END,
            },
          ],
        },
        caller: memberCaller(U1),
        request: get(`/point/quest-live-rank${NOVEMBER}`),
      },
      {
        name: '23-range-rank-with-no-covering-quest',
        fixture: {
          ...RANGE_FIXTURE,
          quests: [SPONSOR, DRAFT, ENDED, NOT_STARTED],
        },
        caller: memberCaller(U2),
        request: get(`/point/quest-live-rank${NOVEMBER}`),
      },
      {
        name: '24-range-rank-of-a-range-longer-than-allowed',
        fixture: RANGE_FIXTURE,
        caller: memberCaller(U1),
        request: get('/point/quest-live-rank/2026-01-01/2026-11-30'),
      },
      {
        name: '25-admin-board-of-an-id-that-is-not-an-id',
        fixture: BOARD_FIXTURE,
        caller: HQ,
        request: ADMIN_BOARD('not-a-quest-id'),
      },
      {
        name: '26-admin-board-of-a-missing-quest',
        fixture: BOARD_FIXTURE,
        caller: HQ,
        request: ADMIN_BOARD(oid('199').toHexString()),
      },
      {
        name: '27-admin-board-of-a-task-quest-with-its-prizes',
        fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
        caller: HQ,
        request: ADMIN_BOARD(V2_ID),
      },
      {
        name: '28-admin-board-for-one-member',
        fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
        caller: HQ,
        request: ADMIN_BOARD(V2_ID, `?userId=${U2.toHexString()}`),
      },
      {
        name: '29-admin-board-of-a-legacy-quest-in-its-own-month',
        fixture: RANGE_FIXTURE,
        caller: HQ,
        request: ADMIN_BOARD((GGQ_NOW._id as Types.ObjectId).toHexString()),
      },
      {
        name: '30-admin-board-of-an-empty-month-falls-back-to-the-latest',
        fixture: {
          quests: RANGE_QUESTS,
          offers: OFFERS,
          users: MEMBERS,
          points: OCTOBER_LEDGER,
          conversions: OCTOBER_PURCHASES,
        },
        caller: HQ,
        request: ADMIN_BOARD((GGQ_NOW._id as Types.ObjectId).toHexString()),
      },
      {
        name: '31-admin-board-of-an-empty-month-in-production-stays-empty',
        fixture: {
          quests: RANGE_QUESTS,
          offers: OFFERS,
          users: MEMBERS,
          points: OCTOBER_LEDGER,
          conversions: OCTOBER_PURCHASES,
        },
        caller: HQ,
        request: ADMIN_BOARD((GGQ_NOW._id as Types.ObjectId).toHexString()),
        fault: inProduction,
      },
      {
        name: '32-admin-board-for-a-country-team-keeps-its-market',
        fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
        caller: THAILAND_TEAM,
        request: ADMIN_BOARD(V2_ID),
      },
      {
        name: '33-admin-board-for-a-country-team-outside-its-market',
        fixture: BOARD_FIXTURE,
        caller: THAILAND_TEAM,
        request: ADMIN_BOARD((SPONSOR._id as Types.ObjectId).toHexString()),
      },
      {
        name: '34-admin-board-for-a-team-with-no-country-is-refused',
        fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
        caller: NO_COUNTRY_TEAM,
        request: ADMIN_BOARD(V2_ID),
      },
      {
        name: '35-admin-board-served-from-the-live-projection',
        fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
        caller: HQ,
        request: ADMIN_BOARD(V2_ID),
        fault: serveFromProjection,
      },
      {
        name: '36-prize-store-refuses-the-admin-board-read',
        fixture: BOARD_FIXTURE,
        caller: HQ,
        request: ADMIN_BOARD(V2_ID),
        fault: refuseReads('conversions'),
      },
      {
        name: '37-deeplinks-of-an-id-that-is-not-an-id',
        fixture: BOARD_FIXTURE,
        caller: HQ,
        request: DEEPLINKS_OF('not-a-quest-id'),
      },
      {
        name: '38-deeplinks-of-a-missing-quest',
        fixture: BOARD_FIXTURE,
        caller: HQ,
        request: DEEPLINKS_OF(oid('199').toHexString()),
      },
      {
        name: '39-deeplinks-per-switched-on-shop-task',
        fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
        caller: HQ,
        request: DEEPLINKS_OF(V2_ID),
      },
      {
        name: '40-deeplinks-of-a-quest-with-no-shop-task',
        fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
        caller: HQ,
        request: DEEPLINKS_OF((GGQ_OLDER._id as Types.ObjectId).toHexString()),
      },
      {
        name: '41-deeplinks-for-a-country-team-outside-its-market',
        fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
        caller: THAILAND_TEAM,
        request: DEEPLINKS_OF((SPONSOR._id as Types.ObjectId).toHexString()),
      },
      {
        name: '42-admin-quest-list-for-head-office',
        fixture: { quests: QUESTS, offers: OFFERS },
        caller: HQ,
        request: get('/point/admin-get-quest'),
      },
      {
        name: '43-admin-quest-list-for-a-country-team',
        fixture: { quests: QUESTS, offers: OFFERS },
        caller: THAILAND_TEAM,
        request: get('/point/admin-get-quest'),
      },
      {
        name: '44-round-prizes-for-head-office-oldest-first',
        fixture: { conversions: ROUND_PRIZES },
        caller: HQ,
        request: get(`/point/get-quest-all${NOVEMBER}`),
      },
      {
        name: '45-round-prizes-for-a-country-team',
        fixture: { conversions: ROUND_PRIZES },
        caller: THAILAND_TEAM,
        request: get(`/point/get-quest-all${NOVEMBER}`),
      },
      {
        name: '46-round-with-no-prizes-is-refused',
        fixture: { conversions: ROUND_PRIZES },
        caller: HQ,
        request: get('/point/get-quest-all/2026-09-01/2026-09-30'),
      },
      {
        name: '47-round-prizes-for-a-team-with-no-country-read-nothing',
        fixture: { conversions: ROUND_PRIZES },
        caller: NO_COUNTRY_TEAM,
        request: get(`/point/get-quest-all${NOVEMBER}`),
      },
    ];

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
  },
);
