import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import type { Pool } from 'pg';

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
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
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
import {
  QUEST_TASK_STATE_INSPECTOR,
  type QuestTaskCandidateWindow,
  type QuestTaskStateInspection,
  type QuestTaskStateInspector,
} from './quest-task.contract';
import { ReferralProgrammeService } from './referral-programme.service';
import { TasksService } from './tasksService';
import {
  bootPgPointApp,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgMembershipTier,
  insertPgOffer,
  insertPgQuests,
  loggerErrorLog,
  pgPointRecordedHttp,
  truncatePgTables,
  withReadOnlyPgTable,
  type PgHttpServer,
} from './testing/postgres-point-recording-kit';

jest.mock('node:crypto', () => {
  const crypto =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { ...crypto, randomUUID: jest.fn(crypto.randomUUID) };
});

type Row = Record<string, unknown>;
type Fixture = {
  quests?: Row[];
  offers?: Row[];
  membershiptiers?: Row[];
};

const DIR = path.join(__dirname, '../test-support/recorded/point-quest-writes');

const oid = (suffix: string) =>
  new Types.ObjectId(`6403b4${suffix.padStart(18, '0')}`);

const QUEST_ID = oid('1');
const OTHER_QUEST_ID = oid('2');
const MISSING_QUEST_ID = oid('99');
const TIER_GOLD_ID = oid('c1');
const TIER_SILVER_ID = oid('c2');

const at = (iso: string) => new Date(iso);

const WINDOWS = {
  live: {
    start_date: at('2026-10-31T17:00:00.000Z'),
    end_date: at('2026-11-30T16:59:59.999Z'),
  },
  scheduled: {
    start_date: at('2026-11-30T17:00:00.000Z'),
    end_date: at('2026-12-31T16:59:59.999Z'),
  },
  ended: {
    start_date: at('2026-09-30T17:00:00.000Z'),
    end_date: at('2026-10-31T16:59:59.999Z'),
  },
  january: {
    start_date: at('2026-12-31T17:00:00.000Z'),
    end_date: at('2027-01-31T16:59:59.999Z'),
  },
} as const;

type WindowName = keyof typeof WINDOWS;

function offer(n: number, extra: Row = {}): Row {
  return {
    _id: oid(`a${n}`),
    offer_id: 7100 + n,
    merchant_id: 8100 + n,
    offer_name: `Shop ${n}`,
    offer_name_display: `Shop ${n}`,
    disabled: false,
    status: 'approved',
    cashback_allowed: true,
    extra_point: 1,
    ...extra,
  };
}

const STORED_POINTS = [0, 50, 60, 70, 80, 90];

const STORED_LINKS = {
  facebook_post: 'https://example.test/post',
  facebook_page: 'https://example.test/page',
  line: 'https://example.test/line',
};

function storedTask(n: number, extra: Row = {}): Row {
  const points = STORED_POINTS[n];
  return {
    task_key: `task_seed_brand_0${n}`,
    task_type: 'brand_purchase',
    offer: oid(`a${n}`),
    offer_id: 7100 + n,
    merchant_id: 8100 + n,
    points,
    extra_point: points,
    sort_order: n - 1,
    enabled: true,
    wording: `Order from Shop ${n}`,
    wording_en: `Order from Shop ${n}`,
    wording_th: '',
    notes: '',
    ...extra,
  };
}

const STORED_TASKS = [1, 2, 3, 4, 5].map((n) => storedTask(n));

const MIRRORED_OFFERS = [1, 2, 3, 4, 5].map((n) =>
  offer(n, { extra_point: STORED_POINTS[n] }),
);
const PLAIN_OFFERS = [1, 2, 3, 4, 5].map((n) => offer(n));
const FREE_OFFER = offer(6);
const SWITCHED_OFF_OFFER = offer(7, { disabled: true });

function quest(window: WindowName, extra: Row = {}): Row {
  const { start_date, end_date } = WINDOWS[window];
  return {
    _id: QUEST_ID,
    name: 'GGQ test campaign',
    start_date,
    end_date,
    status: window === 'scheduled' ? 'scheduled' : 'open',
    publication_status: 'published',
    reward_model: 'legacy_v1',
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    config_revision: 3,
    campaign_revision: 2,
    tasks: STORED_TASKS,
    rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: end_date,
    blocked_decisions: [],
    ...STORED_LINKS,
    ...extra,
  };
}

const taskV2 = { reward_model: 'task_v2' };

const JANUARY_QUEST: Row = {
  ...quest('january'),
  _id: OTHER_QUEST_ID,
  name: 'GGQ January',
  status: 'scheduled',
};

function tier(id: Types.ObjectId, name: string, isActive: boolean): Row {
  return {
    _id: id,
    name,
    is_active: isActive,
    createdAt: at('2026-10-01T03:00:00.000Z'),
  };
}

const NEW_TASK_POINTS = 55;

function sentTask(
  n: number,
  options: { keyed?: boolean; points?: number; wording?: string } = {},
): Row {
  return {
    task_type: 'brand_purchase',
    ...(options.keyed === false ? {} : { task_key: `task_seed_brand_0${n}` }),
    offer: oid(`a${n}`).toHexString(),
    points: options.points ?? STORED_POINTS[n] ?? NEW_TASK_POINTS,
    enabled: true,
    wording_en: options.wording ?? `Order from Shop ${n}`,
  };
}

const ALL_AUDIENCE = { kind: 'all' };
const NO_CAPS = { max_awards_per_user: null, max_referrals_per_user: null };

function taskSave(
  body: {
    tasks: Row[];
    reward_model?: string;
    expected_config_revision?: number;
    audience?: Row;
  },
  id: Types.ObjectId = QUEST_ID,
): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/tasks`,
    body: {
      reward_model: body.reward_model ?? 'legacy_v1',
      expected_config_revision: body.expected_config_revision ?? 3,
      timezone: 'Asia/Bangkok',
      audience: body.audience ?? ALL_AUDIENCE,
      reward_caps: NO_CAPS,
      tasks: body.tasks,
    },
  };
}

const UNCHANGED_TASKS = [1, 2, 3, 4, 5].map((n) => sentTask(n));

function prizeSave(body: Row, id: Types.ObjectId = QUEST_ID): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/rewards`,
    body: { expected_config_revision: 3, ...body },
  };
}

const STORED_PRIZES = [{ rank: 1, reward: 1000, currency: 'THB' }];

function campaignSave(
  body: Row,
  id: Types.ObjectId = QUEST_ID,
): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/campaign`,
    body: {
      request_key: 'quest-campaign:recorded-0001',
      campaign_revision: 2,
      expected_config_revision: 3,
      ...body,
    },
  };
}

const iso = (date: Date) => date.toISOString();
const sentWindow = (window: WindowName) => ({
  start_date: iso(WINDOWS[window].start_date),
  end_date: iso(WINDOWS[window].end_date),
});

function close(body: Row): RecordedRequest {
  return {
    method: 'PATCH',
    path: '/point/close-quest',
    body: {
      quest_id: QUEST_ID.toHexString(),
      expected_campaign_revision: 2,
      status: 'close',
      ...body,
    },
  };
}

const NO_EFFECTS: QuestTaskStateInspection = {
  has_outbox: false,
  has_progress: false,
  has_award: false,
};

const windowOf = (candidate?: QuestTaskCandidateWindow) =>
  candidate
    ? {
        start_at: new Date(candidate.start_at).toISOString(),
        end_at: new Date(candidate.end_at).toISOString(),
      }
    : null;

const withoutField = (row: Row, field: string): Row => {
  const copy = { ...row };
  delete copy[field];
  return copy;
};

describePgPointRecorded(
  'point.service quest writes PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let httpServer: () => PgHttpServer;
    let closeApp: () => Promise<void>;

    const fenceCalls = callLog();
    const mediaWriteCalls = callLog();
    const analyticsCalls = callLog();
    let fenceState: QuestTaskStateInspection = { ...NO_EFFECTS };

    const effects: Record<string, EffectSource> = {
      'QuestTaskStateInspector.withTaskConfigEditFence': fenceCalls.source,
      'QuestMediaWriteService.execute': mediaWriteCalls.source,
      'AnalyticsService.capture': analyticsCalls.source,
      errors: loggerErrorLog(),
    };

    const normalizeQuestBody = (body: unknown): unknown => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
      const out: Row = { ...(body as Row) };
      if ('__v' in out) delete out.__v;
      if (out.reward_status === false) delete out.reward_status;
      if (out.audience && typeof out.audience === 'object') {
        const aud = out.audience as Row;
        if (!('tier_ids' in aud)) {
          out.audience = { ...aud, tier_ids: [] };
        }
      }
      if ('blocked_decisions' in out && out.blocked_decisions === null) {
        out.blocked_decisions = [];
      }
      if (Array.isArray(out.tasks)) {
        out.tasks = out.tasks.map((task) => {
          if (!task || typeof task !== 'object') return task;
          const copy: Row = { ...(task as Row) };
          if (copy.source_offer_remediation_required === false) {
            delete copy.source_offer_remediation_required;
          }
          return copy;
        });
      }
      return out;
    };

    const replay = pgPointRecordedHttp(() => httpServer(), DIR, {
      effects,
      normalizeLiveResponse(live, recorded) {
        return {
          live: { ...live, body: normalizeQuestBody(live.body) },
          recorded: { ...recorded, body: normalizeQuestBody(recorded.body) },
        };
      },
      normalizeRecordedEffect(key, recorded, live) {
        if (key !== 'errors') return { recorded, live };
        const recErrs = [...((recorded as string[]) ?? [])];
        const liveErrs = [...((live as string[]) ?? [])];
        for (let i = 0; i < liveErrs.length; i += 1) {
          if (liveErrs[i].includes('25006')) {
            const matchIdx = recErrs.findIndex((r) =>
              r.includes('Document failed validation'),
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
          QuestEconomicMutationPolicy,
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
            provide: QUEST_TASK_STATE_INSPECTOR,
            inject: [POSTGRES_POOL],
            useFactory: (pgPool: Pool): QuestTaskStateInspector => {
              const txAdapter = new DirectPgTransactionAdapter(pgPool);
              return {
                withTaskConfigEditFence<T>(
                  qId: string,
                  operation: (
                    state: QuestTaskStateInspection,
                    session: ClientSession,
                  ) => Promise<T>,
                  candidateWindow?: QuestTaskCandidateWindow,
                ): Promise<T> {
                  fenceCalls.record(qId, windowOf(candidateWindow));
                  return txAdapter.run((tx) =>
                    operation(
                      { ...fenceState },
                      tx as unknown as ClientSession,
                    ),
                  );
                },
              };
            },
          },
          {
            provide: QuestMediaWriteService,
            useValue: {
              execute: async (...args: unknown[]) => {
                mediaWriteCalls.record(...args);
                throw new Error('the media write is not part of this slice');
              },
            },
          },
          {
            provide: AnalyticsService,
            useValue: {
              capture: async (...args: unknown[]) => {
                analyticsCalls.record(...args);
              },
            },
          },
          { provide: TasksService, useValue: {} },
          { provide: QuestMediaQaService, useValue: {} },
          { provide: QuestTaskCatalogService, useValue: {} },
          { provide: QuestRevisionService, useValue: {} },
          { provide: ReferralProgrammeService, useValue: {} },
        ],
      })
      class PointQuestWritesPgModule {}

      const booted = await bootPgPointApp({
        label: 'qwrites',
        modules: [PointQuestWritesPgModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: { ...RECORDED_HQ_ADMIN },
        env: {
          QUEST_REVISION_WORKFLOW_ENABLED: undefined,
          REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
        },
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
        'admin_activity_events',
        'membership_tiers',
        'quests',
        'offers',
      ]);
      for (const o of fixture.offers ?? []) {
        await insertPgOffer(pool, schema, o);
      }
      if (fixture.quests?.length) {
        await insertPgQuests(pool, schema, fixture.quests);
      }
      for (const t of fixture.membershiptiers ?? []) {
        await insertPgMembershipTier(pool, schema, t);
      }
      let sequence = 0;
      jest
        .mocked(randomUUID)
        .mockImplementation(
          () =>
            `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
        );
    }

    type Fault = (fn: () => Promise<void>) => Promise<void>;

    const refuseAuditRows: Fault = (fn) =>
      withReadOnlyPgTable(pool, schema, 'admin_activity_events', fn);

    const progressExists: Fault = async (fn) => {
      fenceState = { ...NO_EFFECTS, has_progress: true };
      try {
        await fn();
      } finally {
        fenceState = { ...NO_EFFECTS };
      }
    };

    type RouteStep = {
      name: string;
      fixture: Fixture;
      request: RecordedRequest;
      fault?: Fault;
    };

    const ROUTE_STEPS: RouteStep[] = [
      {
        name: '01-tasks-scheduled-legacy-swaps-a-shop',
        fixture: {
          quests: [quest('scheduled')],
          offers: [...PLAIN_OFFERS, FREE_OFFER],
        },
        request: taskSave({
          tasks: [1, 2, 3, 4]
            .map((n) => sentTask(n))
            .concat([sentTask(6, { keyed: false })]),
        }),
      },
      {
        name: '02-tasks-live-legacy-reprices-and-drops-a-shop',
        fixture: { quests: [quest('live')], offers: MIRRORED_OFFERS },
        request: taskSave({
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
          ],
        }),
      },
      {
        name: '03-tasks-live-legacy-wording-only',
        fixture: { quests: [quest('live')], offers: MIRRORED_OFFERS },
        request: taskSave({
          tasks: [
            sentTask(1),
            sentTask(2, { wording: 'Shop 2: any order counts' }),
            sentTask(3),
            sentTask(4),
            sentTask(5),
          ],
        }),
      },
      {
        name: '04-tasks-unchanged-answer-without-a-write',
        fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
        request: taskSave({ tasks: UNCHANGED_TASKS }),
      },
      {
        name: '05-tasks-stale-config-revision-is-refused',
        fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
        request: taskSave({
          tasks: UNCHANGED_TASKS,
          expected_config_revision: 2,
        }),
      },
      {
        name: '06-tasks-unknown-quest-is-not-found',
        fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
        request: taskSave({ tasks: UNCHANGED_TASKS }, MISSING_QUEST_ID),
      },
      {
        name: '07-tasks-a-switched-off-shop-is-refused',
        fixture: {
          quests: [quest('scheduled')],
          offers: [...PLAIN_OFFERS, SWITCHED_OFF_OFFER],
        },
        request: taskSave({
          tasks: [1, 2, 3, 4]
            .map((n) => sentTask(n))
            .concat([sentTask(7, { keyed: false })]),
        }),
      },
      {
        name: '08-tasks-scheduled-quest-needs-five-tasks',
        fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
        request: taskSave({ tasks: [1, 2, 3, 4].map((n) => sentTask(n)) }),
      },
      {
        name: '09-tasks-absent-config-revision-matches-zero',
        fixture: {
          quests: [withoutField(quest('scheduled'), 'config_revision')],
          offers: [...PLAIN_OFFERS, FREE_OFFER],
        },
        request: taskSave({
          expected_config_revision: 0,
          tasks: [1, 2, 3, 4]
            .map((n) => sentTask(n))
            .concat([sentTask(6, { keyed: false })]),
        }),
      },
      {
        name: '10-tasks-live-task-v2-reprices-in-one-transaction',
        fixture: { quests: [quest('live', taskV2)], offers: MIRRORED_OFFERS },
        request: taskSave({
          reward_model: 'task_v2',
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
          ],
        }),
      },
      {
        name: '11-tasks-live-task-v2-audit-refused-rolls-back',
        fixture: { quests: [quest('live', taskV2)], offers: MIRRORED_OFFERS },
        request: taskSave({
          reward_model: 'task_v2',
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
          ],
        }),
        fault: refuseAuditRows,
      },
      {
        name: '12-tasks-scheduled-task-v2-reads-member-tiers-in-the-transaction',
        fixture: {
          quests: [quest('scheduled', taskV2)],
          offers: PLAIN_OFFERS,
          membershiptiers: [
            tier(TIER_GOLD_ID, 'Gold', true),
            tier(TIER_SILVER_ID, 'Silver', true),
          ],
        },
        request: taskSave({
          reward_model: 'task_v2',
          audience: {
            kind: 'membership_tiers',
            tier_ids: [
              TIER_SILVER_ID.toHexString(),
              TIER_GOLD_ID.toHexString(),
            ],
          },
          tasks: UNCHANGED_TASKS,
        }),
      },
      {
        name: '13-tasks-an-inactive-member-tier-is-refused-in-the-transaction',
        fixture: {
          quests: [quest('scheduled', taskV2)],
          offers: PLAIN_OFFERS,
          membershiptiers: [
            tier(TIER_GOLD_ID, 'Gold', true),
            tier(TIER_SILVER_ID, 'Silver', false),
          ],
        },
        request: taskSave({
          reward_model: 'task_v2',
          audience: {
            kind: 'membership_tiers',
            tier_ids: [
              TIER_GOLD_ID.toHexString(),
              TIER_SILVER_ID.toHexString(),
            ],
          },
          tasks: UNCHANGED_TASKS,
        }),
      },
      {
        name: '14-tasks-scheduled-task-v2-with-progress-is-frozen',
        fixture: { quests: [quest('scheduled', taskV2)], offers: PLAIN_OFFERS },
        request: taskSave({
          reward_model: 'task_v2',
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
            sentTask(5),
          ],
        }),
        fault: progressExists,
      },
      {
        name: '15-tasks-live-task-v2-with-frozen-state-is-refused',
        fixture: {
          quests: [
            quest('live', {
              ...taskV2,
              task_v2_state_frozen_at: at('2026-11-10T03:00:00.000Z'),
              task_v2_state_frozen_reason: 'outbox',
            }),
          ],
          offers: MIRRORED_OFFERS,
        },
        request: taskSave({
          reward_model: 'task_v2',
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
            sentTask(5),
          ],
        }),
      },
      {
        name: '16-tasks-ended-legacy-economics-are-refused',
        fixture: { quests: [quest('ended')], offers: MIRRORED_OFFERS },
        request: taskSave({
          tasks: [
            sentTask(1, { points: 75 }),
            sentTask(2),
            sentTask(3),
            sentTask(4),
            sentTask(5),
          ],
        }),
      },
      {
        name: '20-prizes-scheduled-legacy-change',
        fixture: { quests: [quest('scheduled')] },
        request: prizeSave({
          rewards: [
            { rank: 1, reward: 1500, currency: 'thb' },
            { rank: 2, reward: 500 },
          ],
        }),
      },
      {
        name: '21-prizes-scheduled-task-v2-change-in-a-transaction',
        fixture: { quests: [quest('scheduled', taskV2)] },
        request: prizeSave({
          rewards: [{ rank: 1, reward: 1500, currency: 'THB' }],
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 3,
        }),
      },
      {
        name: '22-prizes-task-v2-with-progress-is-frozen-in-the-fence',
        fixture: { quests: [quest('scheduled', taskV2)] },
        request: prizeSave({ rewards: [{ rank: 1, reward: 1500 }] }),
        fault: progressExists,
      },
      {
        name: '23-prizes-live-task-v2-is-frozen-in-the-fence',
        fixture: { quests: [quest('live', taskV2)] },
        request: prizeSave({
          rewards: [
            { rank: 1, reward: 1000 },
            { rank: 2, reward: 300 },
          ],
          acknowledge_live_reward_change: true,
        }),
      },
      {
        name: '24-prizes-live-legacy-without-acknowledgement-is-refused',
        fixture: { quests: [quest('live')] },
        request: prizeSave({
          rewards: [
            { rank: 1, reward: 1000 },
            { rank: 2, reward: 300 },
          ],
        }),
      },
      {
        name: '25-prizes-live-legacy-adds-a-rank-with-acknowledgement',
        fixture: { quests: [quest('live')] },
        request: prizeSave({
          rewards: [
            { rank: 1, reward: 1000 },
            { rank: 2, reward: 300 },
          ],
          acknowledge_live_reward_change: true,
        }),
      },
      {
        name: '26-prizes-live-legacy-changing-a-saved-prize-is-refused',
        fixture: { quests: [quest('live')] },
        request: prizeSave({
          rewards: [{ rank: 1, reward: 900 }],
          acknowledge_live_reward_change: true,
        }),
      },
      {
        name: '27-prizes-unchanged-answer-without-a-write',
        fixture: { quests: [quest('scheduled')] },
        request: prizeSave({ rewards: STORED_PRIZES }),
      },
      {
        name: '28-prizes-stale-config-revision-is-refused',
        fixture: { quests: [quest('scheduled')] },
        request: prizeSave({
          expected_config_revision: 4,
          rewards: [{ rank: 1, reward: 1500 }],
        }),
      },
      {
        name: '29-prizes-unknown-quest-is-not-found',
        fixture: { quests: [quest('scheduled')] },
        request: prizeSave(
          { rewards: [{ rank: 1, reward: 1500 }] },
          MISSING_QUEST_ID,
        ),
      },
      {
        name: '30-prizes-an-empty-list-is-refused',
        fixture: { quests: [quest('scheduled')] },
        request: prizeSave({ rewards: [] }),
      },
      {
        name: '31-prizes-a-draft-revision-adds-the-draft-clause',
        fixture: {
          quests: [
            quest('scheduled', {
              revision_of: OTHER_QUEST_ID,
              publication_status: 'draft',
            }),
          ],
        },
        request: prizeSave({ rewards: [{ rank: 1, reward: 1500 }] }),
      },
      {
        name: '32-prizes-absent-config-revision-matches-zero',
        fixture: {
          quests: [withoutField(quest('scheduled'), 'config_revision')],
        },
        request: prizeSave({
          expected_config_revision: 0,
          rewards: [{ rank: 1, reward: 1500 }],
        }),
      },
      {
        name: '33-prizes-task-v2-absent-config-revision-joins-both-clauses',
        fixture: {
          quests: [withoutField(quest('scheduled', taskV2), 'config_revision')],
        },
        request: prizeSave({
          expected_config_revision: 0,
          rewards: [{ rank: 1, reward: 1500 }],
        }),
      },
      {
        name: '40-campaign-renames-a-legacy-quest',
        fixture: { quests: [quest('scheduled'), JANUARY_QUEST] },
        request: campaignSave({
          name: 'GGQ December',
          ...sentWindow('scheduled'),
          ...STORED_LINKS,
        }),
      },
      {
        name: '41-campaign-moves-a-task-v2-window-in-a-transaction',
        fixture: { quests: [quest('scheduled', taskV2), JANUARY_QUEST] },
        request: campaignSave({
          ...STORED_LINKS,
          start_date: '2026-12-01T17:00:00.000Z',
          end_date: '2026-12-30T16:59:59.999Z',
        }),
      },
      {
        name: '42-campaign-task-v2-window-move-with-progress-is-frozen',
        fixture: { quests: [quest('scheduled', taskV2)] },
        request: campaignSave({
          ...STORED_LINKS,
          start_date: '2026-12-01T17:00:00.000Z',
          end_date: '2026-12-30T16:59:59.999Z',
        }),
        fault: progressExists,
      },
      {
        name: '43-campaign-an-overlapping-window-is-refused',
        fixture: { quests: [quest('scheduled'), JANUARY_QUEST] },
        request: campaignSave({
          start_date: iso(WINDOWS.scheduled.start_date),
          end_date: '2027-01-10T16:59:59.999Z',
          ...STORED_LINKS,
        }),
      },
      {
        name: '44-campaign-a-sponsor-quest-skips-the-overlap-read',
        fixture: {
          quests: [
            quest('scheduled', { quest_type: 'sponsor', ...taskV2 }),
            { ...JANUARY_QUEST, ...WINDOWS.scheduled },
          ],
        },
        request: campaignSave({
          name: 'Sponsor December',
          ...sentWindow('scheduled'),
          ...STORED_LINKS,
        }),
      },
      {
        name: '45-campaign-stale-campaign-revision-is-refused',
        fixture: { quests: [quest('scheduled')] },
        request: campaignSave({
          campaign_revision: 1,
          name: 'GGQ December',
          ...sentWindow('scheduled'),
          ...STORED_LINKS,
        }),
      },
      {
        name: '46-campaign-absent-campaign-revision-matches-zero',
        fixture: {
          quests: [withoutField(quest('scheduled'), 'campaign_revision')],
        },
        request: campaignSave({
          campaign_revision: 0,
          name: 'GGQ December',
          ...sentWindow('scheduled'),
          ...STORED_LINKS,
        }),
      },
      {
        name: '47-campaign-unknown-quest-is-not-found',
        fixture: { quests: [quest('scheduled')] },
        request: campaignSave(
          { name: 'GGQ December', ...sentWindow('january'), ...STORED_LINKS },
          MISSING_QUEST_ID,
        ),
      },
      {
        name: '48-campaign-window-move-with-a-stale-config-revision',
        fixture: { quests: [quest('scheduled')] },
        request: campaignSave({
          ...STORED_LINKS,
          expected_config_revision: 2,
          start_date: '2026-12-01T17:00:00.000Z',
          end_date: '2026-12-30T16:59:59.999Z',
        }),
      },
      {
        name: '49-campaign-moves-a-legacy-window-without-a-transaction',
        fixture: { quests: [quest('scheduled')] },
        request: campaignSave({
          start_date: '2026-12-01T17:00:00.000Z',
          end_date: '2026-12-30T16:59:59.999Z',
          line: '',
        }),
      },
      {
        name: '50-campaign-a-social-link-change-on-a-live-quest-is-refused',
        fixture: { quests: [quest('live')] },
        request: campaignSave({
          ...sentWindow('live'),
          ...STORED_LINKS,
          line: 'https://example.test/line-2',
        }),
      },
      {
        name: '51-campaign-a-rename-without-the-links-counts-as-an-economic-change',
        fixture: { quests: [quest('scheduled')] },
        request: campaignSave({
          name: 'GGQ December',
          ...sentWindow('scheduled'),
        }),
      },
      {
        name: '60-close-a-published-quest',
        fixture: { quests: [quest('live')] },
        request: close({}),
      },
      {
        name: '61-close-revision-zero-matches-an-absent-revision',
        fixture: {
          quests: [withoutField(quest('live'), 'campaign_revision')],
        },
        request: close({ expected_campaign_revision: 0 }),
      },
      {
        name: '62-close-a-draft-revision-is-refused',
        fixture: {
          quests: [
            quest('scheduled', {
              revision_of: OTHER_QUEST_ID,
              publication_status: 'draft',
            }),
          ],
        },
        request: close({}),
      },
      {
        name: '63-close-a-closed-quest-is-refused',
        fixture: { quests: [quest('live', { status: 'close' })] },
        request: close({}),
      },
      {
        name: '64-close-stale-campaign-revision-is-refused',
        fixture: { quests: [quest('live')] },
        request: close({ expected_campaign_revision: 1 }),
      },
      {
        name: '65-close-an-unknown-quest-is-refused',
        fixture: { quests: [quest('live')] },
        request: close({ quest_id: MISSING_QUEST_ID.toHexString() }),
      },
      {
        name: '70-create-without-banners-is-refused-after-the-overlap-read',
        fixture: { quests: [quest('live')] },
        request: {
          method: 'POST',
          path: '/point/create-quest',
          body: {
            request_key: 'quest-campaign:recorded-0002',
            campaign_revision: 0,
            expected_config_revision: 0,
            name: 'GGQ December',
            ...sentWindow('scheduled'),
          },
        },
      },
      {
        name: '71-create-over-another-campaign-is-refused',
        fixture: { quests: [quest('scheduled')] },
        request: {
          method: 'POST',
          path: '/point/create-quest',
          body: {
            request_key: 'quest-campaign:recorded-0003',
            campaign_revision: 0,
            expected_config_revision: 0,
            name: 'GGQ December again',
            ...sentWindow('scheduled'),
          },
        },
      },
    ];

    it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        await resetTo(step.fixture);
        if (step.fault) {
          await step.fault(() => replay(name, step.request));
        } else {
          await replay(name, step.request);
        }
        if (name === '11-tasks-live-task-v2-audit-refused-rolls-back') {
          const q = await pool.query(
            `SELECT config_revision FROM "${schema}".quests WHERE id = $1`,
            [QUEST_ID.toHexString()],
          );
          const ev = await pool.query(
            `SELECT COUNT(*)::int AS c FROM "${schema}".admin_activity_events`,
          );
          expect(q.rows[0].config_revision).toBe(3);
          expect(ev.rows[0].c).toBe(0);
        }
      },
    );
  },
);
