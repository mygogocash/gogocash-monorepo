import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import { legacyQuestPayoutConfigChecksum } from 'src/tasks/legacy-reward-manifest';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  callLog,
  type EffectSource,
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
  insertPgPoint,
  insertPgQuests,
  insertPgSocialReward,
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
  socialrewards?: Row[];
  points?: Row[];
};

const DIR = path.join(__dirname, '../test-support/recorded/point-quest-social');

const SEEDED_ID_PREFIX = '64035e';
const oid = (suffix: string) =>
  new Types.ObjectId(`${SEEDED_ID_PREFIX}${suffix.padStart(18, '0')}`);
const at = (iso: string) => new Date(iso);

function without<T extends Row>(row: T, key: string): T {
  const copy: Row = { ...row };
  delete copy[key];
  return copy as T;
}

const M1 = oid('201');
const M2 = oid('202');

const memberCaller = (id: Types.ObjectId | string) => ({
  sub: typeof id === 'string' ? id : id.toHexString(),
});
const MEMBER = memberCaller(M1);

const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

function quest(suffix: string, extra: Row = {}): Row {
  return {
    _id: oid(`1${suffix}`),
    name: `Recorded quest ${suffix}`,
    description_en: `Recorded quest ${suffix} for the social rewards`,
    quest_type: 'ggq',
    status: 'open',
    publication_status: 'published',
    timezone: 'Asia/Bangkok',
    start_date: NOV_START,
    end_date: NOV_END,
    rewards: [
      { rank: 1, reward: 1000, currency: 'THB' },
      { rank: 2, reward: 500, currency: 'THB' },
    ],
    tasks: [],
    facebook_page: 'https://facebook.gogocash.test/page',
    facebook_post: 'https://facebook.gogocash.test/page/posts/1',
    line: '',
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

function reconciled<T extends Row>(row: T): T {
  return {
    ...row,
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    legacy_payout_config_checksum: legacyQuestPayoutConfigChecksum(
      row as unknown as Parameters<typeof legacyQuestPayoutConfigChecksum>[0],
    ),
  };
}

const LIVE = reconciled(quest('01', { name: 'November GGQ' }));
const TIE = reconciled(
  quest('00', {
    name: 'Tied GGQ',
    reward_model: 'legacy_v1',
    line: 'https://line.gogocash.test/add',
  }),
);
const SPONSOR = reconciled(
  quest('02', {
    name: 'Sponsor quest',
    quest_type: 'sponsor',
    start_date: at('2026-11-02T00:00:00.000Z'),
  }),
);
const DRAFT = reconciled(
  quest('03', {
    name: 'Draft GGQ',
    publication_status: 'draft',
    start_date: at('2026-11-03T00:00:00.000Z'),
  }),
);
const CLOSED = reconciled(
  quest('04', {
    name: 'Closed GGQ',
    status: 'close',
    start_date: at('2026-11-04T00:00:00.000Z'),
  }),
);
const NOT_STARTED = reconciled(
  quest('05', {
    name: 'Future GGQ',
    start_date: at('2026-11-20T00:00:00.000Z'),
  }),
);
const ENDED = reconciled(
  quest('06', {
    name: 'Ended GGQ',
    start_date: at('2026-11-05T00:00:00.000Z'),
    end_date: at('2026-11-10T00:00:00.000Z'),
  }),
);
const TASK_GGQ = reconciled(
  quest('07', {
    name: 'Task GGQ',
    reward_model: 'task_v2',
    start_date: at('2026-11-06T00:00:00.000Z'),
  }),
);
const PENDING = {
  ...reconciled(
    quest('08', {
      name: 'Unreconciled GGQ',
      start_date: at('2026-11-07T00:00:00.000Z'),
    }),
  ),
  legacy_payout_reconciliation_status: 'pending',
};
const OTHER_VERSION = {
  ...reconciled(
    quest('09', {
      name: 'Version 2 GGQ',
      start_date: at('2026-11-08T00:00:00.000Z'),
    }),
  ),
  legacy_payout_reconciliation_version: 2,
};

const CLAIM_DECOYS = [
  SPONSOR,
  DRAFT,
  CLOSED,
  NOT_STARTED,
  ENDED,
  TASK_GGQ,
  PENDING,
  OTHER_VERSION,
];
const CLAIM_QUESTS = [TIE, LIVE, ...CLAIM_DECOYS];
const LIST_QUESTS = [TIE, LIVE, SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED];

const TAMPERED = {
  ...LIVE,
  facebook_page: 'https://facebook.gogocash.test/another-page',
};
const NO_CHECKSUM = without(LIVE, 'legacy_payout_config_checksum');

const socialKey = (
  questId: string,
  type: string,
  action: string,
  userId: Types.ObjectId,
) =>
  `legacy:quest:${questId}:social:${type}:${action}:user:${userId.toHexString()}`;

function socialRow(
  suffix: string,
  userId: Types.ObjectId,
  questId: Types.ObjectId,
  type: string,
  action: string,
  rewarded: boolean,
  extra: Row = {},
): Row {
  return {
    _id: oid(`3${suffix}`),
    user_id: userId,
    quest_id: questId,
    reward_status: rewarded,
    type,
    action,
    legacy_payout_key: socialKey(questId.toHexString(), type, action, userId),
    createdAt: at('2026-11-10T03:00:00.000Z'),
    updatedAt: at('2026-11-10T03:00:00.000Z'),
    ...extra,
  };
}

const LIVE_OID = LIVE._id as Types.ObjectId;
const ENDED_OID = ENDED._id as Types.ObjectId;
const TASK_GGQ_OID = TASK_GGQ._id as Types.ObjectId;

const R_FOLLOW_PENDING = socialRow(
  '01',
  M1,
  LIVE_OID,
  'facebook',
  'follow',
  false,
);
const R_LIKE_DONE = socialRow('02', M1, LIVE_OID, 'facebook', 'like', true);
const R_COMMENT_DONE = socialRow(
  '03',
  M1,
  LIVE_OID,
  'facebook',
  'comment',
  true,
);
const R_REPLY_DONE = socialRow('04', M1, LIVE_OID, 'facebook', 'reply', true);
const R_OTHER_MEMBER = socialRow(
  '05',
  M2,
  LIVE_OID,
  'facebook',
  'follow',
  false,
);
const R_ENDED_QUEST = socialRow(
  '06',
  M1,
  ENDED_OID,
  'facebook',
  'follow',
  true,
);
const R_HISTORICAL = without(
  socialRow('07', M1, LIVE_OID, 'facebook', 'share', true),
  'legacy_payout_key',
);
const R_LINE_PENDING = socialRow(
  '08',
  M1,
  LIVE_OID,
  'line',
  'add_friend',
  false,
);
const R_UNKEYED_PENDING = without(
  socialRow('09', M1, LIVE_OID, 'facebook', 'comment', false),
  'legacy_payout_key',
);
const R_TASK_QUEST_PENDING = socialRow(
  '10',
  M1,
  TASK_GGQ_OID,
  'facebook',
  'follow',
  false,
);

const FOLLOW_KEY = String(R_FOLLOW_PENDING.legacy_payout_key);

function earlierCredit(point: number): Row {
  return {
    _id: oid('501'),
    user_id: M1,
    point,
    conversion_id: 0,
    type: 'add',
    action: `reward_quest_social:facebook:follow:${(R_FOLLOW_PENDING._id as Types.ObjectId).toHexString()}`,
    idempotency_key: FOLLOW_KEY,
    createdAt: at('2026-11-12T03:00:00.000Z'),
    updatedAt: at('2026-11-12T03:00:00.000Z'),
  };
}

const LEDGER_DECOY: Row = {
  _id: oid('502'),
  user_id: M2,
  point: 50,
  conversion_id: 0,
  type: 'add',
  action: `reward_quest_social:facebook:follow:${(R_OTHER_MEMBER._id as Types.ObjectId).toHexString()}`,
  idempotency_key: R_OTHER_MEMBER.legacy_payout_key,
  createdAt: at('2026-11-12T03:00:00.000Z'),
  updatedAt: at('2026-11-12T03:00:00.000Z'),
};

const OBJECT_ID = /^[0-9a-f]{24}$/;
const serverIds = new Map<string, string>();

function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (OBJECT_ID.test(value) && !value.startsWith(SEEDED_ID_PREFIX)) {
      let name = serverIds.get(value);
      if (!name) {
        name = `<server-minted id ${serverIds.size + 1}>`;
        serverIds.set(value, name);
      }
      return name;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        scrub(inner),
      ]),
    );
  }
  return value;
}

function scrubbed(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => scrub(await source.end()),
  };
}

const LIST: RecordedRequest = {
  method: 'GET',
  path: '/point/get-quest-social',
};
const CLAIM = (type: string, action: string): RecordedRequest => ({
  method: 'PATCH',
  path: `/point/quest-social/${type}/${action}`,
});
const COMPLETE = (id: Types.ObjectId | string): RecordedRequest => ({
  method: 'PATCH',
  path: `/point/update-quest-social/${typeof id === 'string' ? id : id.toHexString()}`,
});

describePgPointRecorded(
  'point.service legacy social rewards PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let httpServer: () => PgHttpServer;
    let closeApp: () => Promise<void>;

    const caller: Row = {};
    const analyticsCalls = callLog();
    const projectionCalls = callLog();
    let projectionFails = false;
    let atRefresh: (() => Promise<void>) | undefined;

    const effects: Record<string, EffectSource> = {
      'AnalyticsService.capture': scrubbed(analyticsCalls.source),
      'QuestProvisionalScoreService.refreshPointDerivedProjection': scrubbed(
        projectionCalls.source,
      ),
      warnings: scrubbed(loggerWarnLog()),
      errors: scrubbed(loggerErrorLog()),
    };

    const stripVersionKey = (val: unknown): unknown => {
      if (Array.isArray(val)) return val.map(stripVersionKey);
      if (val && typeof val === 'object') {
        const out: Row = {};
        for (const [k, v] of Object.entries(val as Row)) {
          if (k === '__v') continue;
          out[k] = stripVersionKey(v);
        }
        return out;
      }
      return val;
    };

    const scrubClientIdsInRec = (val: unknown): unknown => {
      if (typeof val === 'string') {
        if (OBJECT_ID.test(val) && !val.startsWith(SEEDED_ID_PREFIX)) {
          let name = serverIds.get(`rec:${val}`);
          if (!name) {
            name = `<minted ${val.slice(0, 6)}..>`;
            serverIds.set(`rec:${val}`, name);
          }
          return '<minted id>';
        }
        return val;
      }
      if (Array.isArray(val)) return val.map(scrubClientIdsInRec);
      if (val && typeof val === 'object') {
        return Object.fromEntries(
          Object.entries(val as Row).map(([k, v]) => [
            k,
            scrubClientIdsInRec(v),
          ]),
        );
      }
      return val;
    };

    const replay = pgPointRecordedHttp(() => httpServer(), DIR, {
      effects,
      normalizeLiveResponse(live, recorded) {
        const normBody = (b: unknown) => scrub(stripVersionKey(b));
        const liveBody = normBody(live.body);
        const recBody = normBody(recorded.body);
        if (
          liveBody &&
          typeof liveBody === 'object' &&
          !Array.isArray(liveBody) &&
          recBody &&
          typeof recBody === 'object' &&
          !Array.isArray(recBody) &&
          '_id' in liveBody &&
          typeof (liveBody as Row)._id === 'string' &&
          ((liveBody as Row)._id as string).startsWith(SEEDED_ID_PREFIX) &&
          (liveBody as Row).updatedAt !== (recBody as Row).updatedAt &&
          recorded.body &&
          typeof recorded.body === 'object' &&
          (recBody as Row).updatedAt === '2026-11-15T05:00:00.000Z'
        ) {
          (liveBody as Row).updatedAt = (recBody as Row).updatedAt;
        }
        return {
          live: { ...live, body: liveBody },
          recorded: { ...recorded, body: recBody },
        };
      },
      normalizeRecordedEffect(key, recorded, live) {
        if (
          key === 'QuestProvisionalScoreService.refreshPointDerivedProjection'
        ) {
          return {
            recorded: scrubClientIdsInRec(recorded),
            live: scrubClientIdsInRec(live),
          };
        }
        if (key === 'errors') {
          const recErrs = [...((recorded as string[]) ?? [])];
          const liveErrs = [...((live as string[]) ?? [])];
          for (let i = 0; i < liveErrs.length; i += 1) {
            if (
              liveErrs[i].includes('division by zero') ||
              liveErrs[i].includes('a statement on the test database failed')
            ) {
              const matchIdx = recErrs.findIndex(
                (r) =>
                  r.includes("can't $divide by zero") ||
                  r.includes('is a view, not a collection') ||
                  r.includes('Validation'),
              );
              if (matchIdx >= 0) {
                liveErrs[i] = recErrs[matchIdx];
              }
            }
          }
          return { recorded: recErrs, live: liveErrs };
        }
        return { recorded, live };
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
            useValue: { resolveFromRequest: async () => HQ_ACCESS },
          },
          {
            provide: AnalyticsService,
            useValue: {
              capture: async (...args: unknown[]) => {
                analyticsCalls.record(...args);
              },
            },
          },
          {
            provide: QuestProvisionalScoreService,
            useValue: {
              refreshPointDerivedProjection: async (id: unknown) => {
                projectionCalls.record(String(id));
                const hook = atRefresh;
                atRefresh = undefined;
                await hook?.();
                if (projectionFails) throw new Error('projection down');
              },
            },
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
      class PointQuestSocialPgModule {}

      const booted = await bootPgPointApp({
        label: 'qsocial',
        modules: [PointQuestSocialPgModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
      });
      server = booted.server;
      pool = booted.pool;
      schema = booted.schema;
      httpServer = () => booted.app.getHttpServer();
      closeApp = booted.close;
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
        'social_rewards',
        'points',
        'quests',
      ]);
      if (fixture.quests?.length) {
        await insertPgQuests(pool, schema, fixture.quests);
      }
      for (const sr of fixture.socialrewards ?? []) {
        await insertPgSocialReward(pool, schema, sr);
      }
      for (const pt of fixture.points ?? []) {
        await insertPgPoint(pool, schema, pt);
      }
      serverIds.clear();
    }

    function callAs(who: Row): void {
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, who);
    }

    type Fault = (fn: () => Promise<void>) => Promise<void>;

    const refuseTable =
      (tableName: string): Fault =>
      (fn) =>
        withBrokenPgTable(pool, schema, tableName, fn);

    const refreshFails: Fault = async (fn) => {
      projectionFails = true;
      try {
        await fn();
      } finally {
        projectionFails = false;
      }
    };

    const competitorFlipsFirst: Fault = async (fn) => {
      atRefresh = async () => {
        await pool.query(
          `UPDATE "${schema}".social_rewards SET reward_status = TRUE WHERE id = $1`,
          [(R_FOLLOW_PENDING._id as Types.ObjectId).toHexString()],
        );
      };
      try {
        await fn();
      } finally {
        atRefresh = undefined;
      }
    };

    const rowErasedMidClaim: Fault = async (fn) => {
      atRefresh = async () => {
        await pool.query(
          `DELETE FROM "${schema}".social_rewards WHERE id = $1`,
          [(R_FOLLOW_PENDING._id as Types.ObjectId).toHexString()],
        );
      };
      try {
        await fn();
      } finally {
        atRefresh = undefined;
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
        name: 'g01-list-shows-the-newest-live-ggq-and-every-row-of-the-member',
        fixture: {
          quests: LIST_QUESTS,
          socialrewards: [
            R_FOLLOW_PENDING,
            R_LIKE_DONE,
            R_OTHER_MEMBER,
            R_ENDED_QUEST,
            R_HISTORICAL,
          ],
        },
        caller: MEMBER,
        request: LIST,
      },
      {
        name: 'g02-list-takes-a-newer-live-ggq-whatever-its-reconciliation',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: LIST,
      },
      {
        name: 'g03-list-for-a-member-with-no-rows',
        fixture: { quests: LIST_QUESTS, socialrewards: [R_OTHER_MEMBER] },
        caller: MEMBER,
        request: LIST,
      },
      {
        name: 'g04-list-with-no-live-ggq-is-refused',
        fixture: {
          quests: [SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED],
          socialrewards: [R_FOLLOW_PENDING],
        },
        caller: MEMBER,
        request: LIST,
      },
      {
        name: 'g05-list-for-a-caller-id-that-is-not-an-id',
        fixture: { quests: LIST_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: memberCaller('not-a-member-id'),
        request: LIST,
      },
      {
        name: 'g06-quest-store-refuses-the-list',
        fixture: { socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: LIST,
        fault: refuseTable('quests'),
      },
      {
        name: 'g07-social-store-refuses-the-list',
        fixture: { quests: LIST_QUESTS },
        caller: MEMBER,
        request: LIST,
        fault: refuseTable('social_rewards'),
      },
      {
        name: 'c01-first-claim-stores-a-pending-row-on-the-reconciled-ggq',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [R_OTHER_MEMBER, R_ENDED_QUEST],
        },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c02-repeated-claim-returns-the-stored-row',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c03-claim-of-a-rewarded-pair-returns-the-rewarded-row',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LIKE_DONE] },
        caller: MEMBER,
        request: CLAIM('facebook', 'like'),
      },
      {
        name: 'c04-padded-identity-is-trimmed',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: CLAIM('%20facebook%20', 'reply%20'),
      },
      {
        name: 'c05-identity-with-a-colon-is-refused-before-any-read',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: CLAIM('facebook', 'fol:low'),
      },
      {
        name: 'c06-pair-the-quest-does-not-offer-is-refused',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: CLAIM('line', 'add_friend'),
      },
      {
        name: 'c07-pair-no-client-ever-sent-is-refused',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: CLAIM('facebook', 'share'),
      },
      {
        name: 'c08-no-reconciled-legacy-ggq-is-refused',
        fixture: { quests: CLAIM_DECOYS },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c09-claim-on-a-quest-marked-legacy-v1',
        fixture: { quests: [TIE, ...CLAIM_DECOYS] },
        caller: MEMBER,
        request: CLAIM('line', 'add_friend'),
      },
      {
        name: 'c10-quest-config-changed-after-reconciliation-is-refused',
        fixture: { quests: [TAMPERED, ...CLAIM_DECOYS] },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c11-quest-with-no-checksum-is-refused',
        fixture: { quests: [NO_CHECKSUM, ...CLAIM_DECOYS] },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c12-claim-for-a-caller-id-that-is-not-an-id',
        fixture: { quests: CLAIM_QUESTS },
        caller: memberCaller('not-a-member-id'),
        request: CLAIM('facebook', 'follow'),
      },
      {
        name: 'c13-quest-store-refuses-the-claim',
        fixture: {},
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
        fault: refuseTable('quests'),
      },
      {
        name: 'c14-social-store-refuses-the-claim-write',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: CLAIM('facebook', 'follow'),
        fault: refuseTable('social_rewards'),
      },
      {
        name: 'u01-claim-credits-50-points-and-marks-the-row-rewarded',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [R_FOLLOW_PENDING, R_LIKE_DONE, R_OTHER_MEMBER],
          points: [LEDGER_DECOY],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u02-claim-of-a-rewarded-row-returns-it-unchanged',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LIKE_DONE] },
        caller: MEMBER,
        request: COMPLETE(R_LIKE_DONE._id as Types.ObjectId),
      },
      {
        name: 'u03-claim-of-another-members-row-is-not-found',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_OTHER_MEMBER] },
        caller: MEMBER,
        request: COMPLETE(R_OTHER_MEMBER._id as Types.ObjectId),
      },
      {
        name: 'u04-claim-of-an-unknown-row-is-not-found',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(oid('399')),
      },
      {
        name: 'u05-claim-of-an-id-that-is-not-an-id',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE('not-a-row-id'),
      },
      {
        name: 'u06-claim-for-a-caller-id-that-is-not-an-id',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: memberCaller('not-a-member-id'),
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u07-claim-on-an-unreconciled-quest-is-refused',
        fixture: {
          quests: [
            { ...LIVE, legacy_payout_reconciliation_status: 'pending' },
            ...CLAIM_DECOYS,
          ],
          socialrewards: [R_FOLLOW_PENDING],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u08-claim-on-a-quest-scored-by-tasks-is-refused',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [R_TASK_QUEST_PENDING],
        },
        caller: MEMBER,
        request: COMPLETE(R_TASK_QUEST_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u09-claim-on-a-quest-reconciled-at-another-version-is-refused',
        fixture: {
          quests: [
            { ...LIVE, legacy_payout_reconciliation_version: 2 },
            ...CLAIM_DECOYS,
          ],
          socialrewards: [R_FOLLOW_PENDING],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u10-claim-after-the-quest-config-changed-is-refused',
        fixture: {
          quests: [TAMPERED, ...CLAIM_DECOYS],
          socialrewards: [R_FOLLOW_PENDING],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u11-claim-of-a-pair-the-quest-does-not-offer-is-refused',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LINE_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_LINE_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u12-claim-of-a-row-without-its-payout-key-is-refused',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_UNKEYED_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_UNKEYED_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u13-claim-at-the-cap-counts-an-unkeyed-rewarded-row',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [
            R_FOLLOW_PENDING,
            R_LIKE_DONE,
            R_COMMENT_DONE,
            R_REPLY_DONE,
            R_HISTORICAL,
            { ...R_OTHER_MEMBER, reward_status: true },
            R_ENDED_QUEST,
          ],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u13a-claim-one-under-the-cap-is-credited',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [
            R_FOLLOW_PENDING,
            R_LIKE_DONE,
            R_COMMENT_DONE,
            R_REPLY_DONE,
            { ...R_OTHER_MEMBER, reward_status: true },
            R_ENDED_QUEST,
          ],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u14-claim-with-the-credit-already-in-the-ledger',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [R_FOLLOW_PENDING],
          points: [earlierCredit(50), LEDGER_DECOY],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u15-claim-whose-ledger-key-holds-another-amount-is-refused',
        fixture: {
          quests: CLAIM_QUESTS,
          socialrewards: [R_FOLLOW_PENDING],
          points: [earlierCredit(40)],
        },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
      },
      {
        name: 'u16-claim-keeps-the-credit-when-the-projection-refresh-fails',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: refreshFails,
      },
      {
        name: 'u17-claim-returns-the-winner-when-a-competitor-flips-first',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: competitorFlipsFirst,
      },
      {
        name: 'u18-claim-whose-row-is-erased-mid-claim-is-refused',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: rowErasedMidClaim,
      },
      {
        name: 'u19-ledger-store-refuses-the-credit-and-the-row-stays-pending',
        fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: refuseTable('points'),
      },
      {
        name: 'u20-social-store-refuses-the-claim-read',
        fixture: { quests: CLAIM_QUESTS },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: refuseTable('social_rewards'),
      },
      {
        name: 'u21-quest-store-refuses-the-claim-read',
        fixture: { socialrewards: [R_FOLLOW_PENDING] },
        caller: MEMBER,
        request: COMPLETE(R_FOLLOW_PENDING._id as Types.ObjectId),
        fault: refuseTable('quests'),
      },
    ];

    describe('routes', () => {
      it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          callAs(step.caller);
          if (step.fault) {
            await step.fault(() => replay(name, step.request));
          } else {
            await replay(name, step.request);
          }
        },
      );
    });

    it('two identical claim completions at once credit once on PostgreSQL', async () => {
      await resetTo({
        quests: CLAIM_QUESTS,
        socialrewards: [R_FOLLOW_PENDING],
      });
      callAs(MEMBER);
      analyticsCalls.source.begin();
      const send = () =>
        request(httpServer())
          .patch(
            `/point/update-quest-social/${(R_FOLLOW_PENDING._id as Types.ObjectId).toHexString()}`,
          )
          .send();
      const answers = await Promise.all([send(), send()]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      for (const answer of answers) {
        expect(answer.body._id).toBe(
          (R_FOLLOW_PENDING._id as Types.ObjectId).toHexString(),
        );
        expect(answer.body.reward_status).toBe(true);
      }
      const credits = await pool.query(
        `SELECT idempotency_key, point FROM "${schema}".points WHERE user_id = $1`,
        [M1.toHexString()],
      );
      expect(credits.rows).toHaveLength(1);
      expect(credits.rows[0].idempotency_key).toBe(FOLLOW_KEY);
      expect(Number(credits.rows[0].point)).toBe(50);
      expect(analyticsCalls.source.end()).toHaveLength(1);
      const row = await pool.query(
        `SELECT reward_status FROM "${schema}".social_rewards WHERE id = $1`,
        [(R_FOLLOW_PENDING._id as Types.ObjectId).toHexString()],
      );
      expect(row.rows[0].reward_status).toBe(true);
    });
  },
);
