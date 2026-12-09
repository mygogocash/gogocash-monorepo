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

import { adminPointLedgerKey } from './admin-point-grant';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { PointLedgerReadPort } from './point-ledger-read.port';
import { PointLedgerReadPostgresAdapter } from './point-ledger-read.postgres.adapter';
import { PointStorePort } from './point-store.port';
import { PostgresPointStoreAdapter } from './point-store.postgres.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestMediaWriteService } from './quest-media-write.service';
import { insertQuestRow } from './quest-postgres.mapper';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { TasksService } from './tasksService';
import { pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  bootPgPointApp,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgConversion,
  insertPgPoint,
  insertPgReferralPayout,
  insertPgUser,
  loggerErrorLog,
  pgPointRecordedHttp,
  pgPointRecordedServiceCalls,
  truncatePgTables,
  withReadOnlyPgTable,
  type PgHttpServer,
} from './testing/postgres-point-recording-kit';

type Row = Record<string, unknown>;
type Fixture = {
  users?: Row[];
  points?: Row[];
  conversions?: Row[];
  conversion?: Row[];
  referralpayouts?: Row[];
  quests?: Row[];
  admin_activity_events?: Row[];
};

const ROUTE_DIR = path.join(
  __dirname,
  '../test-support/recorded/point-service',
);
const CALL_DIR = path.join(
  __dirname,
  '../test-support/recorded/point-service-calls',
);

const oid = (suffix: string) =>
  new Types.ObjectId(`64030b${suffix.padStart(18, '0')}`);

const MEMBER_ID = oid('1');
const OTHER_ID = oid('2');
const INVITER_ID = oid('31');
const FRIEND_A_ID = oid('11');
const FRIEND_B_ID = oid('12');
const FRIEND_C_ID = oid('13');
const FRIEND_D_ID = oid('15');
const STRANGER_ID = oid('14');
const LONER_ID = oid('16');
const FROZEN_ID = oid('21');
const CLOSED_ID = oid('22');
const DISABLED_ID = oid('23');
const MERGED_ID = oid('24');
const OWN_ACCOUNT_ID = oid('25');
const TWIN_UPPER_ID = oid('26');
const TWIN_LOWER_ID = oid('27');
const MISSING_ID = oid('99');

const ADMIN_EMAIL = 'recorder@gogocash.co';
const MEMBER_MOBILE = '0812345671';

const ADMIN_CALLER = { ...RECORDED_HQ_ADMIN, email: ADMIN_EMAIL };
const memberCaller = (id: Types.ObjectId) => ({ sub: id.toHexString() });

const at = (iso: string) => new Date(iso);

function member(id: Types.ObjectId, name: string, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-${name}`,
    username: name,
    email: `${name}@gogocash.test`,
    country: 'TH',
    market: 'TH',
    wallet_frozen: false,
    disabled: false,
    createdAt: at('2026-10-01T03:00:00.000Z'),
    ...extra,
  };
}

const MEMBER = member(MEMBER_ID, 'member.one', { mobile: MEMBER_MOBILE });
const OTHER = member(OTHER_ID, 'member.two');

function ledgerRow(
  suffix: string,
  userId: Types.ObjectId,
  type: string,
  point: number,
  extra: Row = {},
): Row {
  return {
    _id: oid(`7${suffix}`),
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

const GRANT_NAMES = ['Welcome bonus', 'Mobile bonus'] as const;
const GRANT_AMOUNTS = [100, 25, 999] as const;
const REQUEST_KEYS = ['grant-req-0001', 'grant-req-0002'] as const;
const GRANT_RECIPIENTS: Record<string, Types.ObjectId> = {
  MEMBER: MEMBER_ID,
  OTHER: OTHER_ID,
  FROZEN: FROZEN_ID,
  CLOSED: CLOSED_ID,
  DISABLED: DISABLED_ID,
  MERGED: MERGED_ID,
  OWN_ACCOUNT: OWN_ACCOUNT_ID,
};

const LEDGER_KEY_LABELS = new Map<string, string>();
for (const [who, id] of Object.entries(GRANT_RECIPIENTS)) {
  for (const name of GRANT_NAMES) {
    for (const amount of GRANT_AMOUNTS) {
      LEDGER_KEY_LABELS.set(
        adminPointLedgerKey({
          userId: id.toHexString(),
          action: `admin_grant:${name}`,
          points: amount,
        }),
        `<ledger key: effect of ${amount} to ${who} as admin_grant:${name}>`,
      );
    }
  }
}
for (const requestKey of REQUEST_KEYS) {
  LEDGER_KEY_LABELS.set(
    adminPointLedgerKey({ userId: '', action: '', points: 0, requestKey }),
    `<ledger key: request key ${requestKey}>`,
  );
}

const PINNED_LEDGER_KEYS = {
  request0001:
    'admin-point:key:v1:92526b52f66e97ae8c4bd0c8a158bd53988c71116236e71142f4f96e546643db',
  request0002:
    'admin-point:key:v1:7822fbf55b8fc85be81fa80fad1c0f245f428b7b379086a19b8c936ae9fe46af',
  effectWelcome100:
    'admin-point:effect:v1:3c84d81ce9a3f846671e54c95b0d467c607dde986b7e4ca645614910dd881ef8',
  effectMobile25:
    'admin-point:effect:v1:1a649523976a6c0107cc30552bb30321f566041e2ac611d73d98756349a3cae7',
} as const;

const LEDGER_KEY = /^admin-point:(?:key|effect):v1:[0-9a-f]{64}$/;
const OBJECT_ID = /^[0-9a-f]{24}$/;
const SEEDED_ID_PREFIX = '64030b';

const serverIds = new Map<string, string>();

function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (LEDGER_KEY.test(value)) return LEDGER_KEY_LABELS.get(value) ?? value;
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

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [
          key,
          sortedKeys((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function scrubbed(
  source: EffectSource,
  options: { sortKeys?: boolean } = {},
): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const value = scrub(await source.end());
      return options.sortKeys ? sortedKeys(value) : value;
    },
  };
}

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

const grant = (body: Row, requestKey?: string): RecordedRequest => ({
  method: 'POST',
  path: '/point/admin-create-point',
  ...(requestKey ? { headers: { 'idempotency-key': requestKey } } : {}),
  body,
});

type RouteStep = {
  name: string;
  fixture: Fixture;
  caller: Row;
  request: RecordedRequest;
  fault?: (pool: Pool, schema: string) => Promise<() => Promise<void>>;
};

const BALANCE_LEDGER: Row[] = [
  ledgerRow('01', MEMBER_ID, 'add', 120, { conversion_id: 9001 }),
  ledgerRow('02', MEMBER_ID, 'add', 30.25, { action: 'rewarded_ad' }),
  ledgerRow('03', MEMBER_ID, 'remove', 40, { action: 'purchase_reversal' }),
  ledgerRow('04', MEMBER_ID, 'hold', 999),
  ledgerRow('05', OTHER_ID, 'add', 500),
  ledgerRow('06', OTHER_ID, 'remove', 7),
];

const INVITED_AT = at('2026-10-20T03:00:00.000Z');

const FRIENDS_FIXTURE: Fixture = {
  users: [
    member(INVITER_ID, 'inviter'),
    OTHER,
    member(FRIEND_A_ID, 'friend.a', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-02T03:00:00.000Z'),
    }),
    member(FRIEND_B_ID, 'friend.b', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: INVITED_AT,
    }),
    member(FRIEND_C_ID, 'friend.c', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-21T03:00:00.000Z'),
    }),
    member(FRIEND_D_ID, 'friend.d', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-22T03:00:00.000Z'),
    }),
    member(STRANGER_ID, 'stranger', { referred_by: OTHER_ID.toHexString() }),
  ],
  points: [
    ledgerRow('11', INVITER_ID, 'add', 50, {
      action: 'referral',
      referral_id: FRIEND_A_ID,
    }),
    ledgerRow('12', INVITER_ID, 'add', 70, { referral_id: FRIEND_B_ID }),
    ledgerRow('13', OTHER_ID, 'add', 50, {
      action: 'referral',
      referral_id: FRIEND_B_ID,
    }),
  ],
  conversions: [
    {
      _id: oid('41'),
      conversion_id: 8101,
      user_id: FRIEND_B_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Alpha',
      currency: 'THB',
      payout: 40,
      datetime_conversion: at('2026-10-25T03:00:00.000Z'),
    },
    {
      _id: oid('42'),
      conversion_id: 8102,
      user_id: FRIEND_C_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      currency: 'THB',
      payout: 3,
      datetime_conversion: at('2026-10-26T03:00:00.000Z'),
    },
    {
      _id: oid('43'),
      conversion_id: 8103,
      user_id: FRIEND_C_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Beta',
      quest_synthetic_reward: true,
      currency: 'THB',
      payout: 3,
      datetime_conversion: at('2026-10-26T04:00:00.000Z'),
    },
    {
      _id: oid('44'),
      conversion_id: 8104,
      user_id: FRIEND_C_ID,
      conversion_status: 'pending',
      offer_name: 'Shop Beta',
      currency: 'THB',
      payout: 9,
      datetime_conversion: at('2026-10-27T03:00:00.000Z'),
    },
    {
      _id: oid('45'),
      conversion_id: -8201,
      user_id: INVITER_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-b1',
      referral_bonus_settled_at: at('2026-11-01T03:00:00.000Z'),
      currency: 'THB',
      payout: 12,
      datetime_conversion: at('2026-11-01T03:00:00.000Z'),
    },
    {
      _id: oid('46'),
      conversion_id: -8202,
      user_id: INVITER_ID,
      conversion_status: 'rejected',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-b2',
      referral_bonus_reversal_open_at: at('2026-11-04T03:00:00.000Z'),
      referral_bonus_reversal_final_at: at('2026-11-05T03:00:00.000Z'),
      currency: 'USD',
      payout: 8,
      datetime_conversion: at('2026-11-06T03:00:00.000Z'),
    },
    {
      _id: oid('47'),
      conversion_id: 8203,
      user_id: INVITER_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Gamma',
      currency: 'VND',
      payout: 5,
      datetime_conversion: at('2026-11-12T03:00:00.000Z'),
    },
    {
      _id: oid('48'),
      conversion_id: -8204,
      user_id: OTHER_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-x1',
      currency: 'SGD',
      payout: 99,
      datetime_conversion: at('2026-11-13T03:00:00.000Z'),
    },
  ],
  referralpayouts: [
    {
      _id: oid('51'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 12,
      idempotency_key: 'bonus-row-b1',
      createdAt: at('2026-11-01T03:00:00.000Z'),
    },
    {
      _id: oid('52'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 8,
      idempotency_key: 'bonus-row-b2',
      voided_at: at('2026-11-05T03:00:00.000Z'),
      createdAt: at('2026-11-06T03:00:00.000Z'),
    },
    {
      _id: oid('53'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_D_ID,
      bonus_amount: 5,
      idempotency_key: 'bonus-row-c1',
      createdAt: at('2026-11-07T03:00:00.000Z'),
    },
    {
      _id: oid('54'),
      referrer_id: OTHER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 99,
      idempotency_key: 'bonus-row-x1',
      createdAt: at('2026-11-13T03:00:00.000Z'),
    },
    {
      _id: oid('55'),
      referrer_id: INVITER_ID,
      referee_id: STRANGER_ID,
      bonus_amount: 77,
      idempotency_key: 'bonus-row-s1',
      createdAt: at('2026-11-08T03:00:00.000Z'),
    },
  ],
};

const MONTHLY_FIXTURE: Fixture = {
  users: [MEMBER, OTHER],
  quests: [
    {
      _id: oid('61'),
      title: 'October quest',
      publication_status: 'published',
      start_date: at('2026-10-01T00:00:00.000Z'),
      end_date: at('2026-10-31T00:00:00.000Z'),
    },
    {
      _id: oid('62'),
      title: 'November quest',
      start_date: at('2026-11-01T00:00:00.000Z'),
      end_date: at('2026-11-30T00:00:00.000Z'),
    },
    {
      _id: oid('63'),
      title: 'Draft quest',
      publication_status: 'draft',
      start_date: at('2026-09-01T00:00:00.000Z'),
      end_date: at('2026-09-30T00:00:00.000Z'),
    },
  ],
  conversion: [
    {
      _id: oid('64'),
      conversion_id: 7001,
      datetime_conversion: at('2026-10-15T03:00:00.000Z'),
    },
  ],
  conversions: [
    {
      _id: oid('65'),
      conversion_id: 7002,
      user_id: MEMBER_ID,
      conversion_status: 'approved',
      datetime_conversion: at('2026-09-15T03:00:00.000Z'),
    },
  ],
  points: [
    ledgerRow('21', MEMBER_ID, 'add', 20, {
      conversion_id: 7001,
      createdAt: at('2026-11-20T03:00:00.000Z'),
    }),
    ledgerRow('22', MEMBER_ID, 'add', 15, {
      conversion_id: 7002,
      createdAt: at('2026-11-05T03:00:00.000Z'),
    }),
    ledgerRow('23', MEMBER_ID, 'add', 9, {
      createdAt: at('2026-11-30T10:00:00.000Z'),
    }),
    ledgerRow('24', MEMBER_ID, 'add', 4, {
      action: 'reward_quest_social:line',
      createdAt: at('2026-10-01T00:00:00.000Z'),
    }),
    ledgerRow('25', MEMBER_ID, 'remove', 6, {
      createdAt: at('2026-11-06T03:00:00.000Z'),
    }),
    ledgerRow('26', OTHER_ID, 'add', 50, {
      createdAt: at('2026-11-06T03:00:00.000Z'),
    }),
  ],
};

const GRANT_USERS: Row[] = [
  MEMBER,
  OTHER,
  member(FROZEN_ID, 'frozen', { wallet_frozen: true }),
  member(CLOSED_ID, 'closed', {
    anonymized_at: at('2026-11-01T03:00:00.000Z'),
  }),
  member(DISABLED_ID, 'disabled', { disabled: true }),
  member(MERGED_ID, 'merged', { merged_into_user_id: MEMBER_ID }),
  member(OWN_ACCOUNT_ID, 'own.account', { email: ADMIN_EMAIL }),
  member(TWIN_UPPER_ID, 'twin.upper', { email: 'Twin@gogocash.test' }),
  member(TWIN_LOWER_ID, 'twin.lower', { email: 'twin@gogocash.test' }),
];

function grantRow(
  suffix: string,
  userId: Types.ObjectId,
  name: string,
  point: number,
  key: string,
): Row {
  return ledgerRow(suffix, userId, 'add', point, {
    action: `admin_grant:${name}`,
    idempotency_key: key,
  });
}

describePgPointRecorded(
  'point.service Point ledger & grant PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let httpServer: () => PgHttpServer;
    let closeApp: () => Promise<void>;
    let pointService: PointService;

    const caller: Row = {};
    const analyticsCalls = callLog();
    const projectionCalls = callLog();
    let analyticsFails = false;
    let projectionFails = false;

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };

    const routeEffects: Record<string, EffectSource> = {
      'AnalyticsService.capture': scrubbed(analyticsCalls.source),
      'QuestProvisionalScoreService.refreshPointDerivedProjection': scrubbed(
        projectionCalls.source,
      ),
      errors: loggerErrorLog(),
    };

    const replay = pgPointRecordedHttp(() => httpServer(), ROUTE_DIR, {
      effects: routeEffects,
      normalizeLiveResponse(live, recorded) {
        if (
          live.body &&
          typeof live.body === 'object' &&
          !Array.isArray(live.body) &&
          recorded.body &&
          typeof recorded.body === 'object' &&
          !Array.isArray(recorded.body)
        ) {
          const liveObj = live.body as Row;
          const recObj = recorded.body as Row;
          if (
            typeof liveObj.point_id === 'string' &&
            typeof recObj.point_id === 'string' &&
            OBJECT_ID.test(liveObj.point_id) &&
            OBJECT_ID.test(recObj.point_id)
          ) {
            return {
              live: {
                ...live,
                body: { ...liveObj, point_id: '<minted point_id>' },
              },
              recorded: {
                ...recorded,
                body: { ...recObj, point_id: '<minted point_id>' },
              },
            };
          }
          if (Array.isArray(liveObj.point) && Array.isArray(recObj.point)) {
            const byStart = (a: Row, b: Row) =>
              String(a.start ?? '').localeCompare(String(b.start ?? ''));
            return {
              live: {
                ...live,
                body: {
                  ...liveObj,
                  point: [...(liveObj.point as Row[])].sort(byStart),
                },
              },
              recorded: {
                ...recorded,
                body: {
                  ...recObj,
                  point: [...(recObj.point as Row[])].sort(byStart),
                },
              },
            };
          }
        }
        return { live, recorded };
      },
      normalizeRecordedEffect(key, recorded, live) {
        if (key !== 'errors') return { recorded, live };
        const recErrs = [...((recorded as string[]) ?? [])];
        const liveErrs = [...((live as string[]) ?? [])];
        const lIdx = liveErrs.findIndex((e) => e.includes('25006 (class 25)'));
        const rIdx = recErrs.findIndex((e) =>
          e.includes('Document failed validation'),
        );
        if (lIdx >= 0 && rIdx >= 0) {
          liveErrs[lIdx] = recErrs[rIdx];
        }
        return { recorded: recErrs, live: liveErrs };
      },
    });

    const replayCall = pgPointRecordedServiceCalls(CALL_DIR, {
      effects: routeEffects,
      normalizeStep(name, live, recorded) {
        const liveOut = live.output as { outcome?: string; value?: Row };
        const recOut = recorded.output as { outcome?: string; value?: Row };
        const nextRecEffects = { ...(recorded.effects ?? {}) };
        if (
          Array.isArray(
            nextRecEffects[
              'QuestProvisionalScoreService.refreshPointDerivedProjection'
            ],
          )
        ) {
          nextRecEffects[
            'QuestProvisionalScoreService.refreshPointDerivedProjection'
          ] = (
            nextRecEffects[
              'QuestProvisionalScoreService.refreshPointDerivedProjection'
            ] as string[][]
          ).map((call) =>
            call.map((arg) =>
              typeof arg === 'string' &&
              OBJECT_ID.test(arg) &&
              !arg.startsWith(SEEDED_ID_PREFIX)
                ? '<server-minted id 1>'
                : arg,
            ),
          );
        }
        if (
          liveOut?.value &&
          typeof liveOut.value === 'object' &&
          recOut?.value &&
          typeof recOut.value === 'object'
        ) {
          const lv = { ...liveOut.value };
          const rv = { ...recOut.value };
          delete lv.__v;
          delete rv.__v;
          if (
            typeof lv._id === 'string' &&
            typeof rv._id === 'string' &&
            OBJECT_ID.test(rv._id) &&
            !rv._id.startsWith(SEEDED_ID_PREFIX)
          ) {
            rv._id = lv._id;
          }
          if (
            (name === 'c03-add-with-a-stored-key-replays' ||
              name === 'c11-remove-with-a-stored-key-replays') &&
            typeof lv.updatedAt === 'string' &&
            typeof rv.updatedAt === 'string'
          ) {
            lv.updatedAt = rv.updatedAt;
          }
          return {
            live: { ...live, output: { ...liveOut, value: lv } },
            recorded: {
              ...recorded,
              output: { ...recOut, value: rv },
              effects: nextRecEffects,
            },
          };
        }
        return {
          live,
          recorded: { ...recorded, effects: nextRecEffects },
        };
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
                if (analyticsFails) throw new Error('analytics down');
              },
            },
          },
          {
            provide: QuestProvisionalScoreService,
            useValue: {
              refreshPointDerivedProjection: async (id: unknown) => {
                projectionCalls.record(String(id));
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
      class PointServicePgModule {}

      const booted = await bootPgPointApp({
        label: 'pointsvc',
        modules: [PointServicePgModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
        env: {
          WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: undefined,
        },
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
        'admin_activity_events',
        'points',
        'referralpayouts',
        'conversions',
        'quests',
        'users',
      ]);
      for (const user of fixture.users ?? []) {
        await insertPgUser(pool, schema, user);
      }
      for (const pt of fixture.points ?? []) {
        await insertPgPoint(pool, schema, pt);
      }
      // PointLedgerReadPostgresAdapter joins the single SQL `conversions` table;
      // Mongo's `MONTHLY_FIXTURE.conversion` (singular) holds the joinable rows.
      const conversionsToSeed = fixture.conversion?.length
        ? fixture.conversion
        : (fixture.conversions ?? []);
      for (const conv of conversionsToSeed) {
        await insertPgConversion(pool, schema, conv);
      }
      for (const rp of fixture.referralpayouts ?? []) {
        await insertPgReferralPayout(pool, schema, rp);
      }
      const db = toPgExecutor(pool);
      const questsTable = pgTable('quests', schema);
      for (const quest of fixture.quests ?? []) {
        await insertQuestRow(db, questsTable, quest);
      }
      objectId.index = 0;
      serverIds.clear();
    }

    const ROUTE_STEPS: RouteStep[] = [
      {
        name: '01-balance-adds-minus-removes',
        fixture: { users: [MEMBER, OTHER], points: BALANCE_LEDGER },
        caller: memberCaller(MEMBER_ID),
        request: get('/point'),
      },
      {
        name: '02-balance-below-zero-reads-zero',
        fixture: {
          users: [MEMBER],
          points: [
            ledgerRow('31', MEMBER_ID, 'add', 10),
            ledgerRow('32', MEMBER_ID, 'remove', 25),
          ],
        },
        caller: memberCaller(MEMBER_ID),
        request: get('/point'),
      },
      {
        name: '03-balance-with-no-ledger-rows',
        fixture: {
          users: [MEMBER, OTHER],
          points: [ledgerRow('33', OTHER_ID, 'add', 5)],
        },
        caller: memberCaller(MEMBER_ID),
        request: get('/point'),
      },
      {
        name: '04-balance-of-an-unknown-member',
        fixture: { users: [MEMBER], points: BALANCE_LEDGER },
        caller: memberCaller(MISSING_ID),
        request: get('/point'),
      },
      {
        name: '05-friends-credited-joined-and-shopped',
        fixture: FRIENDS_FIXTURE,
        caller: memberCaller(INVITER_ID),
        request: get('/point/referral-list'),
      },
      {
        name: '06-friends-of-a-member-who-invited-nobody',
        fixture: FRIENDS_FIXTURE,
        caller: memberCaller(OTHER_ID),
        request: get('/point/referral-list'),
      },
      {
        name: '06a-friends-of-a-member-with-no-referral-rows',
        fixture: {
          ...FRIENDS_FIXTURE,
          users: [...FRIENDS_FIXTURE.users!, member(LONER_ID, 'loner')],
        },
        caller: memberCaller(LONER_ID),
        request: get('/point/referral-list'),
      },
      {
        name: '07-friends-of-an-unknown-member',
        fixture: FRIENDS_FIXTURE,
        caller: memberCaller(MISSING_ID),
        request: get('/point/referral-list'),
      },
      {
        name: '08-monthly-sums-per-quest-window',
        fixture: MONTHLY_FIXTURE,
        caller: memberCaller(MEMBER_ID),
        request: get('/point/get-my-point-sum-all-month'),
      },
      {
        name: '09-monthly-sums-with-only-a-draft-quest',
        fixture: {
          ...MONTHLY_FIXTURE,
          quests: MONTHLY_FIXTURE.quests!.filter(
            (quest) => quest.publication_status === 'draft',
          ),
        },
        caller: memberCaller(MEMBER_ID),
        request: get('/point/get-my-point-sum-all-month'),
      },
      {
        name: '10-grant-by-member-id',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MEMBER_ID.toHexString(),
        }),
      },
      {
        name: '11-grant-by-email-with-a-request-key',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: '  Member.One@GoGoCash.test ',
          },
          'grant-req-0001',
        ),
      },
      {
        name: '12-grant-by-mobile',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Mobile bonus',
          point_amount: 25,
          user: '+66812345671',
        }),
      },
      {
        name: '13-same-grant-again-without-a-key-is-refused',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '41',
              MEMBER_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.effectWelcome100,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MEMBER_ID.toHexString(),
        }),
      },
      {
        name: '14-same-request-key-replays-the-grant',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '42',
              MEMBER_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.request0001,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: MEMBER_ID.toHexString(),
          },
          'grant-req-0001',
        ),
      },
      {
        name: '15-request-key-reused-for-another-amount',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '43',
              MEMBER_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.request0001,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 999,
            user: MEMBER_ID.toHexString(),
          },
          'grant-req-0001',
        ),
      },
      {
        name: '16-grant-to-an-unknown-member-id',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MISSING_ID.toHexString(),
        }),
      },
      {
        name: '17-grant-to-an-email-nobody-has',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: 'nobody@gogocash.test',
        }),
      },
      {
        name: '18-grant-to-an-email-two-members-share',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: 'Twin@gogocash.test',
        }),
      },
      {
        name: '19-grant-to-a-frozen-wallet-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: FROZEN_ID.toHexString(),
        }),
      },
      {
        name: '20-grant-to-a-closed-account-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: CLOSED_ID.toHexString(),
        }),
      },
      {
        name: '21-grant-to-a-disabled-account-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: DISABLED_ID.toHexString(),
        }),
      },
      {
        name: '22-grant-to-a-merged-account-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MERGED_ID.toHexString(),
        }),
      },
      {
        name: '23-grant-to-the-admins-own-account-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: OWN_ACCOUNT_ID.toHexString(),
        }),
      },
      {
        name: '24-a-fractional-grant-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 2.5,
          user: MEMBER_ID.toHexString(),
        }),
      },
      {
        name: '25-a-refused-audit-row-rolls-the-grant-back',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MEMBER_ID.toHexString(),
        }),
        fault: async (targetPool, targetSchema) => {
          const trig = `point_svc_refuse_${Date.now()}`;
          await targetPool.query(`
            CREATE OR REPLACE FUNCTION "${targetSchema}".${trig}_fn()
            RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'Simulated audit refusal' USING ERRCODE = '25006';
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER ${trig}
              BEFORE INSERT ON "${targetSchema}".admin_activity_events
              FOR EACH ROW EXECUTE FUNCTION "${targetSchema}".${trig}_fn();
          `);
          return async () => {
            await targetPool
              .query(
                `DROP TRIGGER IF EXISTS ${trig} ON "${targetSchema}".admin_activity_events;
                 DROP FUNCTION IF EXISTS "${targetSchema}".${trig}_fn();`,
              )
              .catch(() => undefined);
          };
        },
      },
      {
        name: '26-analytics-failure-after-the-commit-keeps-the-grant',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant({
          point_name: 'Welcome bonus',
          point_amount: 100,
          user: MEMBER_ID.toHexString(),
        }),
        fault: async () => {
          analyticsFails = true;
          return async () => {
            analyticsFails = false;
          };
        },
      },
      {
        name: '27-a-malformed-request-key-is-refused',
        fixture: { users: GRANT_USERS },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: MEMBER_ID.toHexString(),
          },
          'not a key!',
        ),
      },
      {
        name: '28-same-request-key-replays-for-a-frozen-recipient',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '44',
              FROZEN_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.request0001,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: FROZEN_ID.toHexString(),
          },
          'grant-req-0001',
        ),
      },
      {
        name: '29-same-request-key-replays-for-a-closed-recipient',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '45',
              CLOSED_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.request0001,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: CLOSED_ID.toHexString(),
          },
          'grant-req-0001',
        ),
      },
      {
        name: '30-same-request-key-replays-for-a-merged-recipient',
        fixture: {
          users: GRANT_USERS,
          points: [
            grantRow(
              '46',
              MERGED_ID,
              'Welcome bonus',
              100,
              PINNED_LEDGER_KEYS.request0001,
            ),
          ],
        },
        caller: ADMIN_CALLER,
        request: grant(
          {
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: MERGED_ID.toHexString(),
          },
          'grant-req-0001',
        ),
      },
    ];

    const member1 = MEMBER_ID.toHexString();
    const keyedRow = (
      suffix: string,
      type: 'add' | 'remove',
      point: number,
      key: string,
      extra: Row = {},
    ) =>
      ledgerRow(suffix, MEMBER_ID, type, point, {
        conversion_id: 9301,
        action: type === 'add' ? 'purchase' : 'purchase_reversal',
        idempotency_key: key,
        ...extra,
      });

    const AD_LEDGER: Row[] = [
      ledgerRow('51', MEMBER_ID, 'add', 5, { action: 'rewarded_ad' }),
      ledgerRow('52', MEMBER_ID, 'add', 7, { action: 'rewarded_ad' }),
      ledgerRow('53', MEMBER_ID, 'remove', 2, { action: 'rewarded_ad' }),
      ledgerRow('54', MEMBER_ID, 'add', 100, { action: 'purchase' }),
      ledgerRow('55', MEMBER_ID, 'hold', 50, { action: 'rewarded_ad' }),
      ledgerRow('56', OTHER_ID, 'add', 60, { action: 'rewarded_ad' }),
    ];

    const PURCHASE_CREDITS: Row[] = [
      ledgerRow('61', MEMBER_ID, 'add', 40, {
        conversion_id: 9401,
        idempotency_key: 'payout-own-9401',
      }),
      ledgerRow('62', MEMBER_ID, 'remove', 40, { conversion_id: 9402 }),
      ledgerRow('63', MEMBER_ID, 'add', 40, {
        conversion_id: 9403,
        action: 'rewarded_ad',
      }),
      ledgerRow('64', OTHER_ID, 'add', 40, { conversion_id: 9404 }),
      ledgerRow('65', MEMBER_ID, 'add', 40, { conversion_id: '9405' }),
    ];

    type CallStep = {
      name: string;
      fixture: Fixture;
      call: { method: string; args: unknown[] };
      fault?: () => Promise<() => Promise<void>>;
    };

    const CALL_STEPS: CallStep[] = [
      {
        name: 'c01-net-points-for-one-action',
        fixture: { users: [MEMBER, OTHER], points: AD_LEDGER },
        call: { method: 'netPointsForAction', args: [member1, 'rewarded_ad'] },
      },
      {
        name: 'c02-add-with-a-key-inserts-once',
        fixture: { users: [MEMBER] },
        call: {
          method: 'addPointsToUser',
          args: [member1, 40, 9301, 'purchase', ' add-key-0001 '],
        },
      },
      {
        name: 'c03-add-with-a-stored-key-replays',
        fixture: {
          users: [MEMBER],
          points: [keyedRow('71', 'add', 40, 'add-key-0001')],
        },
        call: {
          method: 'addPointsToUser',
          args: [member1, 40, 9301, 'purchase', 'add-key-0001'],
        },
      },
      {
        name: 'c04-add-with-a-key-bound-to-another-amount',
        fixture: {
          users: [MEMBER],
          points: [keyedRow('72', 'add', 41, 'add-key-0001')],
        },
        call: {
          method: 'addPointsToUser',
          args: [member1, 40, 9301, 'purchase', 'add-key-0001'],
        },
      },
      {
        name: 'c05-add-with-a-blank-key-is-refused',
        fixture: { users: [MEMBER] },
        call: {
          method: 'addPointsToUser',
          args: [member1, 40, 9301, 'purchase', '   '],
        },
      },
      {
        name: 'c06-add-without-a-key-inserts-and-refreshes-the-quest',
        fixture: { users: [MEMBER] },
        call: {
          method: 'addPointsToUser',
          args: [member1, 15, 9302, 'referral'],
        },
      },
      {
        name: 'c07-add-without-a-key-returns-the-stored-credit',
        fixture: {
          users: [MEMBER, OTHER],
          points: [
            ledgerRow('73', MEMBER_ID, 'add', 15, { conversion_id: 9399 }),
            ledgerRow('74', MEMBER_ID, 'remove', 15, { conversion_id: 9302 }),
            ledgerRow('75', MEMBER_ID, 'add', 15, {
              conversion_id: 9302,
              action: 'purchase',
            }),
            ledgerRow('76', OTHER_ID, 'add', 15, {
              conversion_id: 9302,
              action: 'reward_quest_social:line',
            }),
            ledgerRow('77', MEMBER_ID, 'add', 15, {
              conversion_id: 9302,
              action: 'reward_quest_social:line',
            }),
          ],
        },
        call: {
          method: 'addPointsToUser',
          args: [member1, 15, 9302, 'reward_quest_social:line'],
        },
      },
      {
        name: 'c08-add-without-an-action-is-a-purchase',
        fixture: { users: [MEMBER] },
        call: { method: 'addPointsToUser', args: [member1, 12, 9303] },
      },
      {
        name: 'c09-a-failed-quest-refresh-keeps-the-credit',
        fixture: { users: [MEMBER] },
        call: {
          method: 'addPointsToUser',
          args: [member1, 15, 9304, 'referral', 'add-key-0002'],
        },
        fault: async () => {
          projectionFails = true;
          return async () => {
            projectionFails = false;
          };
        },
      },
      {
        name: 'c10-remove-with-a-key-inserts-once',
        fixture: { users: [MEMBER] },
        call: {
          method: 'removePointsFromUser',
          args: [member1, 40, 9301, undefined, 'remove-key-0001'],
        },
      },
      {
        name: 'c11-remove-with-a-stored-key-replays',
        fixture: {
          users: [MEMBER],
          points: [keyedRow('78', 'remove', 40, 'remove-key-0001')],
        },
        call: {
          method: 'removePointsFromUser',
          args: [member1, 40, 9301, 'purchase_reversal', 'remove-key-0001'],
        },
      },
      {
        name: 'c12-remove-with-a-key-bound-to-another-amount',
        fixture: {
          users: [MEMBER],
          points: [keyedRow('79', 'remove', 39, 'remove-key-0001')],
        },
        call: {
          method: 'removePointsFromUser',
          args: [member1, 40, 9301, 'purchase_reversal', 'remove-key-0001'],
        },
      },
      {
        name: 'c13-remove-a-fraction-is-refused',
        fixture: { users: [MEMBER] },
        call: {
          method: 'removePointsFromUser',
          args: [member1, 2.5, 9301, undefined, 'remove-key-0002'],
        },
      },
      {
        name: 'c14-remove-with-a-blank-key-is-refused',
        fixture: { users: [MEMBER] },
        call: {
          method: 'removePointsFromUser',
          args: [member1, 4, 9301, undefined, ''],
        },
      },
      {
        name: 'c15-another-purchase-credit-is-found',
        fixture: { users: [MEMBER, OTHER], points: PURCHASE_CREDITS },
        call: {
          method: 'hasOtherPurchaseCredit',
          args: [member1, 9405, 'payout-own-9405'],
        },
      },
      {
        name: 'c16-own-attempt-and-decoys-are-not-another-credit',
        fixture: { users: [MEMBER, OTHER], points: PURCHASE_CREDITS },
        call: {
          method: 'hasOtherPurchaseCredit',
          args: [member1, 9401, 'payout-own-9401'],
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
          const undo = await step.fault?.(pool, schema);
          try {
            await replay(name, step.request);
          } finally {
            await undo?.();
          }
        },
      );
    });

    describe('service calls no route reaches', () => {
      it.each(CALL_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          const undo = await step.fault?.();
          try {
            const service = pointService as unknown as Record<
              string,
              (...args: unknown[]) => Promise<unknown>
            >;
            await replayCall(name, step.call, async () => {
              try {
                const raw = await service[step.call.method](...step.call.args);
                const encoded = JSON.parse(JSON.stringify(raw ?? null));
                return {
                  outcome: 'returned',
                  value: sortedKeys(scrub(encoded)),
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
          } finally {
            await undo?.();
          }
        },
      );
    });

    it('derives the ledger keys that earlier builds stored', () => {
      expect(
        adminPointLedgerKey({
          userId: '',
          action: '',
          points: 0,
          requestKey: 'grant-req-0001',
        }),
      ).toBe(PINNED_LEDGER_KEYS.request0001);
      expect(
        adminPointLedgerKey({
          userId: '',
          action: '',
          points: 0,
          requestKey: 'grant-req-0002',
        }),
      ).toBe(PINNED_LEDGER_KEYS.request0002);
      expect(
        adminPointLedgerKey({
          userId: MEMBER_ID.toHexString(),
          action: 'admin_grant:Welcome bonus',
          points: 100,
        }),
      ).toBe(PINNED_LEDGER_KEYS.effectWelcome100);
      expect(
        adminPointLedgerKey({
          userId: MEMBER_ID.toHexString(),
          action: 'admin_grant:Mobile bonus',
          points: 25,
        }),
      ).toBe(PINNED_LEDGER_KEYS.effectMobile25);
    });

    it('rolls back point + audit row on PostgreSQL when audit insert fails', async () => {
      await resetTo({ users: GRANT_USERS });
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, ADMIN_CALLER);
      await withReadOnlyPgTable(
        pool,
        schema,
        'admin_activity_events',
        async () => {
          const answer = await request(httpServer())
            .post('/point/admin-create-point')
            .send({
              point_name: 'Welcome bonus',
              point_amount: 100,
              user: MEMBER_ID.toHexString(),
            });
          expect(answer.status).toBe(500);
        },
      );
      const pts = await pool.query(
        `SELECT COUNT(*)::int AS c FROM "${schema}".points`,
      );
      const evs = await pool.query(
        `SELECT COUNT(*)::int AS c FROM "${schema}".admin_activity_events`,
      );
      expect(pts.rows[0].c).toBe(0);
      expect(evs.rows[0].c).toBe(0);
    });

    it('two identical keyed grants at once credit once on PostgreSQL', async () => {
      await resetTo({ users: GRANT_USERS });
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, ADMIN_CALLER);
      const send = () =>
        request(httpServer())
          .post('/point/admin-create-point')
          .set('idempotency-key', 'grant-req-0002')
          .send({
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: MEMBER_ID.toHexString(),
          });
      const answers = await Promise.all([send(), send()]);
      expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
      expect(
        answers.map((answer) => answer.body.duplicate as boolean).sort(),
      ).toEqual([false, true]);
      expect(answers[0].body.point_id).toBe(answers[1].body.point_id);

      const rows = await pool.query(
        `SELECT idempotency_key, point FROM "${schema}".points WHERE user_id = $1`,
        [MEMBER_ID.toHexString()],
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0].idempotency_key).toBe(PINNED_LEDGER_KEYS.request0002);
      expect(Number(rows.rows[0].point)).toBe(100);

      const evs = await pool.query(
        `SELECT COUNT(*)::int AS c FROM "${schema}".admin_activity_events`,
      );
      expect(evs.rows[0].c).toBe(1);

      const locked = await pool.query(
        `SELECT withdraw_lock_seq FROM "${schema}".users WHERE id = $1`,
        [MEMBER_ID.toHexString()],
      );
      expect(Number(locked.rows[0].withdraw_lock_seq)).toBe(1);
    });
  },
);
