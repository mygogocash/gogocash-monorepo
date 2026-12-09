import { getConnectionToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { ClientSession } from 'mongodb';
import mongoose, { Types, type Connection } from 'mongoose';

import { pgSql, pgTable, pgRaw } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  CURRENT_QUEST_SCORE_SCOPE,
  QUEST_SCORE_POLICY,
  QUEST_SCORE_POLICY_VERSION,
  questScoreChecksum,
  questScoreOperationalPreimageHash,
  type QuestScoreAction,
  type QuestScoreInspection,
  type QuestScoreOperationPlan,
  type QuestScoreQuestSnapshot,
} from 'src/tasks/quest-conversion-score-operator';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { type EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';
import { UserReadPort } from 'src/user/user-read.port';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES } from './quest-provisional-score.indexes';
import { QuestProvisionalScoreOperatorPort } from './quest-provisional-score.operator.port';
import { PostgresQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.postgres.adapter';
import { stableScorePayloadHash } from './quest-provisional-score.policy';
import { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';

import {
  operatorModule,
  questScoreJournalEvidence,
  QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS,
  QuestProvisionalScoreOperatorRuntime,
  type QuestScoreOperatorApplyArtifact,
} from './quest-provisional-score.operator-runtime';
import {
  clearQuestScorePgTables,
  insertConversionRow,
  insertEventRow,
  insertJobRow,
  insertLeaseRow,
  insertOfferRow,
  insertPointRow,
  insertProjectionRow,
  insertQuestRow,
  insertStateRow,
  insertUserRow,
  listRecordedStepNames,
  pgRowChanges,
  readRecordedStep,
  startQuestScorePg,
  type QuestScorePgContext,
} from './testing/quest-provisional-score.recorded.postgres.kit';

// Keep the synthetic operator scope stable across the monthly production pin.
jest.mock('src/tasks/quest-conversion-score-operator', () => ({
  ...jest.requireActual('src/tasks/quest-conversion-score-operator'),
  CURRENT_QUEST_SCORE_SCOPE: Object.freeze({
    quest_id: '640307000000000000000001',
    window_start_at: '2026-10-31T17:00:00.000Z',
    window_end_exclusive_at: '2026-11-30T17:00:00.000Z',
    arrival_grace_end_at: '2026-12-06T17:00:00.000Z',
  }),
}));

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const pgSkipReason = postgresTestSkipReason();
const suite = mongoUri && !pgSkipReason ? describe : describe.skip;
const RECORDINGS = 'quest-provisional-score-p7';
const RECORDINGS_DIR = `${__dirname}/../test-support/recorded/${RECORDINGS}`;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const OBSERVED = new Date('2026-11-14T05:00:00.000Z');
const POLICY_VERSION = QUEST_SCORE_POLICY_VERSION;
const SCOPE = CURRENT_QUEST_SCORE_SCOPE;
const QUEST = new Types.ObjectId(SCOPE.quest_id);
const OTHER_QUEST = id(2);
const MEMBER = id(3);
const SECOND_MEMBER = id(4);
const GONE_MEMBER = id(5);
const CONVERSION = id(6);
const POINT = id(7);
const WALLET = id(8);
const CASHBACK = id(9);
const RUN = 'p7-source';
const ROLLBACK_RUN = 'p7-rollback';
const REVISED_RUN = 'p7-revised';
const REVISED_SALE_AMOUNT = 150;
const LEASE_KEY = 'quest-provisional-score:authoritative-reconciliation:v1';
const CURSORS = 'quest_conversion_score_operator_cursors';
const JOURNAL = 'quest_conversion_score_operator_preimages';
const ROLLBACKS = 'quest_conversion_score_operator_rollbacks';
const EVENTS = 'quest_conversion_score_events';
const STATES = 'quest_conversion_score_states';
const PROJECTIONS = 'quest_user_score_projections';
const LEASES = 'quest_provisional_score_leases';
const JOBS = 'quest_provisional_score_jobs';
const OPERATIONS = 'quest_conversion_score_operations';
const ROWS = [
  CURSORS,
  JOURNAL,
  ROLLBACKS,
  EVENTS,
  STATES,
  PROJECTIONS,
  'users',
  'conversions',
  'points',
  'withdraws',
  'usermycashbacks',
] as const;

function id(n: number): Types.ObjectId {
  return new Types.ObjectId(`640307${n.toString(16).padStart(18, '0')}`);
}

function quest(): QuestScoreQuestSnapshot & { _id: Types.ObjectId } {
  return {
    _id: QUEST,
    start_date: new Date(SCOPE.window_start_at),
    end_date: new Date(SCOPE.window_end_exclusive_at),
    status: 'active',
    tasks: [],
    rewards: [],
    provisional_scoring: {
      policy: QUEST_SCORE_POLICY,
      state: 'shadow',
      projection_version: POLICY_VERSION,
      window_start_at: new Date(SCOPE.window_start_at),
      window_end_exclusive_at: new Date(SCOPE.window_end_exclusive_at),
      arrival_grace_end_at: new Date(SCOPE.arrival_grace_end_at),
      frozen_at: null,
    },
  };
}

function projection(n: number, userId: Types.ObjectId, score = 0) {
  return {
    _id: id(n),
    quest_id: QUEST,
    user_id: userId,
    projection_version: POLICY_VERSION,
    conversion_points: score,
    merchant_bonus_points: 0,
    threshold_bonus_points: 0,
    referral_points: 0,
    social_points: 0,
    score,
    active_merchant_ids: [],
    source_high_water: 'seed-source',
    point_source_high_water: 'seed-points',
    projected_at: OBSERVED,
    createdAt: OBSERVED,
    updatedAt: OBSERVED,
    __v: 0,
  };
}

function conversion(n: number, userId = MEMBER, status = 'pending') {
  return {
    _id: id(n),
    conversion_id: n,
    provider_conversion_id: String(n),
    provider_account: 'default',
    source: 'involve',
    user_id: userId,
    conversion_status: status,
    datetime_conversion: new Date('2026-11-08T02:00:00.000Z'),
    updatedAt: OBSERVED,
    currency: 'THB',
    sale_amount: 100,
    payout: 10,
    merchant_id: 101,
    flagged: false,
    quest_synthetic_reward: false,
    lifecycle_transition_version: 1,
  };
}

function fixtureDigestLabels(
  coordinator: QuestProvisionalScoreCoordinator,
): ReadonlyMap<string, string> {
  const rejectedPayload = coordinator.sourcePayloadHash(
    conversion(72, MEMBER, 'rejected'),
  );
  const legacySeedPayload = stableScorePayloadHash({
    event_kind: 'operator_canary_legacy_seed',
    operation_run_id: RUN,
    quest_id: SCOPE.quest_id,
    conversion_id: String(id(72)),
    user_id: String(MEMBER),
    legacy_point_id: String(id(75)),
    legacy_score: 44,
    rejected_source_payload_hash: rejectedPayload,
  });
  const events = [
    [
      'pending conversion',
      6,
      coordinator.sourcePayloadHash(conversion(6)),
      100,
    ],
    [
      'second pending conversion',
      70,
      coordinator.sourcePayloadHash(conversion(70)),
      100,
    ],
    [
      'paid conversion',
      71,
      coordinator.sourcePayloadHash(conversion(71, MEMBER, 'paid')),
      100,
    ],
    ['legacy canary seed', 72, legacySeedPayload, 44],
    ['legacy canary removal', 72, rejectedPayload, -44],
    [
      'yet to consume conversion',
      73,
      coordinator.sourcePayloadHash(conversion(73, MEMBER, 'yet_to_consume')),
      100,
    ],
    [
      'revised conversion',
      6,
      coordinator.sourcePayloadHash({
        ...conversion(6),
        sale_amount: REVISED_SALE_AMOUNT,
      }),
      50,
    ],
  ] as const;
  const labels = new Map([
    [questScoreChecksum({ id: String(MEMBER) }), 'member'],
    [questScoreChecksum({ id: String(SECOND_MEMBER) }), 'second member'],
  ]);
  for (const [label, conversionId, sourcePayloadHash, delta] of events) {
    const eventKey = stableScorePayloadHash({
      quest_id: SCOPE.quest_id,
      conversion_id: String(id(conversionId)),
      source_payload_hash: sourcePayloadHash,
      epoch: 1,
      delta,
    });
    labels.set(eventKey, `event: ${label}`);
    if (conversionId === 6) {
      const compensationKey = stableScorePayloadHash({
        rollback_run_id: ROLLBACK_RUN,
        source_run_id: label === 'revised conversion' ? REVISED_RUN : RUN,
        source_event_key: eventKey,
      });
      labels.set(compensationKey, `compensation: ${label}`);
    }
  }
  return labels;
}

const FIXTURE_DIGEST_FIELDS = new Set([
  'user_key',
  'event_key',
  'source_event_key',
  'compensates_event_key',
  'compensation_event_key',
]);

/** The recorder uses a distinct marker for each verified synthetic digest.
 * Check the full value on capture and replay, including event keys in filters. */
function labelFixtureDigests(
  value: unknown,
  labels: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => labelFixtureDigests(entry, labels));
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([field, entry]: [string, unknown]) => {
      if (
        FIXTURE_DIGEST_FIELDS.has(field) &&
        typeof entry === 'string' &&
        /^[a-f\d]{64}$/i.test(entry)
      ) {
        const label = labels.get(entry);
        if (!label) throw new Error(`Unexpected fixture digest in ${field}`);
        return [field, { fixture_digest: label }];
      }
      return [field, labelFixtureDigests(entry, labels)];
    }),
  );
}

function plan(
  action: QuestScoreAction,
  runId: string,
  inspection: QuestScoreInspection,
): QuestScoreOperationPlan {
  const expectedScoring = quest().provisional_scoring ?? null;
  return {
    action,
    run_id: runId,
    quest_id: SCOPE.quest_id,
    mode: 'apply',
    expected_window_start_at: SCOPE.window_start_at,
    expected_window_end_exclusive_at: SCOPE.window_end_exclusive_at,
    expected_quest_start_at: SCOPE.window_start_at,
    expected_quest_end_exclusive_at: SCOPE.window_end_exclusive_at,
    next_quest_start_at: SCOPE.window_start_at,
    next_quest_end_exclusive_at: SCOPE.window_end_exclusive_at,
    expected_scoring: expectedScoring,
    next_scoring: expectedScoring,
    inspection,
    operational_preimage_hash: questScoreOperationalPreimageHash(quest()),
    plan_checksum: 'fixture-plan',
    preimage_checksum: 'fixture-preimage',
    rollback_checksum: 'fixture-rollback',
    rollback: {
      expected_quest_start_at: SCOPE.window_start_at,
      expected_quest_end_exclusive_at: SCOPE.window_end_exclusive_at,
      restore_quest_start_at: SCOPE.window_start_at,
      restore_quest_end_exclusive_at: SCOPE.window_end_exclusive_at,
      expected_scoring: expectedScoring,
      restore_scoring: expectedScoring,
    },
    receipt: {},
  };
}

function replayableObjectIds(step: number): void {
  const constructors = new Set([Types.ObjectId, mongoose.mongo.ObjectId]);
  for (const ctor of constructors) {
    const generator = ctor as unknown as {
      index: number;
      PROCESS_UNIQUE: Uint8Array;
    };
    generator.index = 0;
    generator.PROCESS_UNIQUE = Uint8Array.of(0x64, 0x03, 7, step, 0);
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortKeys(entry)]),
  );
}

const PG_TABLES_FOR_ROWS: Readonly<Record<string, string>> = {
  [EVENTS]: 'quest_conversion_score_events',
  [STATES]: 'quest_conversion_score_states',
  [PROJECTIONS]: 'quest_user_score_projections',
  users: 'users',
  conversions: 'conversions',
  points: 'points',
  withdraws: 'withdraws',
  usermycashbacks: 'user_mycashbacks',
};

const MONGO_ONLY_ROWS = new Set<string>([CURSORS, JOURNAL, ROLLBACKS]);

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value && typeof value === 'object' && '$oid' in value) {
    return String((value as { $oid: unknown }).$oid);
  }
  return String(value);
}

function isoDate(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function jsonRaw(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(jsonRaw);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        jsonRaw(v),
      ]),
    );
  }
  return value;
}

async function insertWithdrawRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const idHex = hexId(row._id);
  const tbl = pgTable('withdraws', ctx.schema);
  const absentKeys = [
    'conversion_id',
    'percent_fee',
    'createdAt',
    'updatedAt',
    'withdraw_mode',
    'idempotency_key',
    'mycashback_voided_at',
    'mycashback_id',
    'status',
    'amount_total',
    'amount_net',
    'currency',
  ].filter((k) => !Object.prototype.hasOwnProperty.call(row, k));
  const extra: Record<string, unknown> = {};
  if (
    Object.prototype.hasOwnProperty.call(row, 'mycashback_id') &&
    !Array.isArray(row.mycashback_id)
  ) {
    extra.mycashback_id = jsonRaw(row.mycashback_id);
  }
  await ctx.db.execute(pgSql`
    INSERT INTO ${tbl} (
      id, user_id, user_id_kind, user_id_raw,
      conversion_id, percent_fee, method,
      status, status_kind, status_raw,
      amount_total, amount_net, amount_net_kind, amount_net_raw,
      currency, currency_kind, currency_raw,
      mycashback_id, updated_at, updated_at_kind, updated_at_raw,
      stored_absent_keys, extra
    ) VALUES (
      ${idHex},
      ${row.user_id ? hexId(row.user_id) : null},
      ${row.user_id ? 'objectid' : null},
      ${row.user_id ? JSON.stringify(jsonRaw(row.user_id)) : null}::jsonb,
      ${[] as number[]}::bigint[],
      ${'0'}::numeric,
      ${'bank'},
      ${typeof row.status === 'string' ? row.status : null},
      ${row.status !== undefined ? typeof row.status : null},
      ${row.status !== undefined ? JSON.stringify(row.status) : null}::jsonb,
      ${typeof row.amount_total === 'number' ? String(row.amount_total) : null}::numeric,
      ${typeof row.amount_net === 'number' ? String(row.amount_net) : null}::numeric,
      ${row.amount_net !== undefined ? typeof row.amount_net : null},
      ${row.amount_net !== undefined ? JSON.stringify(row.amount_net) : null}::jsonb,
      ${typeof row.currency === 'string' ? row.currency : null},
      ${row.currency !== undefined ? typeof row.currency : null},
      ${row.currency !== undefined ? JSON.stringify(row.currency) : null}::jsonb,
      ${Array.isArray(row.mycashback_id) ? row.mycashback_id.map(hexId) : null}::text[],
      ${isoDate(row.updatedAt)}::timestamptz,
      ${row.updatedAt ? 'date' : null},
      ${row.updatedAt ? JSON.stringify(jsonRaw(row.updatedAt)) : null}::jsonb,
      ${absentKeys.length > 0 ? absentKeys : null}::text[],
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

async function insertCashbackRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const idHex = hexId(row._id);
  const tbl = pgTable('user_mycashbacks', ctx.schema);
  const absentKeys = ['buyer_id', 'createdAt', 'updatedAt'].filter(
    (k) => !Object.prototype.hasOwnProperty.call(row, k),
  );
  const extra: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(row, 'balance')) {
    extra.balance = jsonRaw(row.balance);
  }
  await ctx.db.execute(pgSql`
    INSERT INTO ${tbl} (
      id, balance_stored, banned_stored, binded, updated_at, stored_absent_keys, extra
    ) VALUES (
      ${idHex},
      ${Object.prototype.hasOwnProperty.call(row, 'balance')},
      ${Object.prototype.hasOwnProperty.call(row, 'banned')},
      ${typeof row.binded === 'boolean' ? row.binded : null},
      ${isoDate(row.updatedAt)}::timestamptz,
      ${absentKeys.length > 0 ? absentKeys : null}::text[],
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

async function insertUserWithLinks(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  await insertUserRow(ctx, row);
  const userId = hexId(row._id);
  const updates: ReturnType<typeof pgSql>[] = [];
  if (typeof row.wallet_frozen === 'boolean') {
    updates.push(pgSql`wallet_frozen = ${row.wallet_frozen}`);
  }
  if (typeof row.withdraw_lock_seq === 'number') {
    updates.push(pgSql`withdraw_lock_seq = ${row.withdraw_lock_seq}::int`);
  }
  if (updates.length > 0) {
    const usersTbl = pgTable('users', ctx.schema);
    await ctx.db.execute(
      pgSql`UPDATE ${usersTbl} SET ${updates.reduce((a, b) => pgSql`${a}, ${b}`)} WHERE id = ${userId}`,
    );
  }
  if (Array.isArray(row.mycashback_linked_ids)) {
    const linksTbl = pgTable('user_mycashback_links', ctx.schema);
    for (let i = 0; i < row.mycashback_linked_ids.length; i++) {
      await ctx.db.execute(pgSql`
        INSERT INTO ${linksTbl} (user_id, array_index, mycashback_id)
        VALUES (${userId}, ${i}::int, ${hexId(row.mycashback_linked_ids[i])})
      `);
    }
  }
}

async function mirrorInsertToPg(
  ctx: QuestScorePgContext,
  collectionName: string,
  doc: Record<string, unknown>,
): Promise<void> {
  switch (collectionName) {
    case 'quests':
      await insertQuestRow(ctx, doc);
      return;
    case 'users':
      await insertUserWithLinks(ctx, doc);
      return;
    case 'conversions':
      await insertConversionRow(ctx, doc);
      return;
    case 'points':
      await insertPointRow(ctx, doc);
      return;
    case 'offers':
      await insertOfferRow(ctx, doc);
      return;
    case 'withdraws':
      await insertWithdrawRow(ctx, doc);
      return;
    case 'usermycashbacks':
      await insertCashbackRow(ctx, doc);
      return;
    case STATES:
      await insertStateRow(ctx, doc);
      return;
    case EVENTS:
      await insertEventRow(ctx, doc);
      return;
    case PROJECTIONS:
      await insertProjectionRow(ctx, doc);
      return;
    case LEASES:
      await insertLeaseRow(ctx, doc);
      return;
    case JOBS:
      if (doc.conversion_id) await insertJobRow(ctx, doc);
      return;
  }
}

suite(
  'provisional-score operator runtime PG19 recorded parity suite (#6403 Part 7)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let ctx: QuestScorePgContext;
    let moduleRef: TestingModule;
    let runtime: QuestProvisionalScoreOperatorRuntime;
    let coordinator: QuestProvisionalScoreCoordinator;
    let pgOperator: PostgresQuestProvisionalScoreOperatorAdapter;
    let pgEngine: PostgresQuestProvisionalScoreEngineAdapter;
    let pgQueue: PostgresQuestProvisionalScoreQueueAdapter;
    let pgUserRead: PostgresUserReadAdapter;
    let digestLabels: ReadonlyMap<string, string>;
    const sessionPgTx = new WeakMap<object, TransactionToken>();
    const rawDb = () => connection.db!;
    const ctxRef = () => ctx;
    const db = () => {
      const base = rawDb();
      return {
        createCollection: (name: string, ...args: unknown[]) =>
          (
            base.createCollection as (
              ...a: unknown[]
            ) => ReturnType<typeof base.createCollection>
          )(name, ...args),
        dropCollection: (name: string) => base.dropCollection(name),
        listCollections: () => base.listCollections(),
        collection: (name: string) => {
          const col = base.collection(name);
          return {
            find: (...args: unknown[]) =>
              (col.find as (...a: unknown[]) => ReturnType<typeof col.find>)(
                ...args,
              ),
            findOne: (...args: unknown[]) =>
              (
                col.findOne as (
                  ...a: unknown[]
                ) => ReturnType<typeof col.findOne>
              )(...args),
            countDocuments: (...args: unknown[]) =>
              (
                col.countDocuments as (
                  ...a: unknown[]
                ) => ReturnType<typeof col.countDocuments>
              )(...args),
            createIndex: (...args: unknown[]) =>
              (
                col.createIndex as (
                  ...a: unknown[]
                ) => ReturnType<typeof col.createIndex>
              )(...args),
            insertOne: async (
              doc: Record<string, unknown>,
              ...rest: unknown[]
            ) => {
              const row = doc._id ? doc : { _id: new Types.ObjectId(), ...doc };
              const res = await col.insertOne(row, ...(rest as []));
              await mirrorInsertToPg(ctx, name, row);
              return res;
            },
            insertMany: async (
              docs: Array<Record<string, unknown>>,
              ...rest: unknown[]
            ) => {
              const rows = docs.map((d) =>
                d._id ? d : { _id: new Types.ObjectId(), ...d },
              );
              const res = await col.insertMany(rows, ...(rest as []));
              for (const row of rows) await mirrorInsertToPg(ctx, name, row);
              return res;
            },
            deleteOne: async (
              filter: Record<string, unknown>,
              ...rest: unknown[]
            ) => {
              const res = await col.deleteOne(filter, ...(rest as []));
              const pgName =
                PG_TABLES_FOR_ROWS[name] ??
                (name === 'quests'
                  ? 'quests'
                  : name === LEASES
                    ? LEASES
                    : name === JOBS
                      ? JOBS
                      : name === 'offers'
                        ? 'offers'
                        : undefined);
              if (pgName && filter._id) {
                const tbl = pgTable(pgName, ctx.schema);
                await ctx.db.execute(
                  pgSql`DELETE FROM ${tbl} WHERE id = ${hexId(filter._id)}`,
                );
              }
              return res;
            },
            deleteMany: async (
              filter: Record<string, unknown>,
              ...rest: unknown[]
            ) => {
              const res = await col.deleteMany(filter, ...(rest as []));
              const pgName =
                PG_TABLES_FOR_ROWS[name] ??
                (name === 'quests'
                  ? 'quests'
                  : name === LEASES
                    ? LEASES
                    : name === JOBS
                      ? JOBS
                      : name === 'offers'
                        ? 'offers'
                        : undefined);
              if (pgName && Object.keys(filter).length === 0) {
                const tbl = pgTable(pgName, ctx.schema);
                await ctx.db.execute(pgSql`TRUNCATE TABLE ${tbl} CASCADE`);
              }
              return res;
            },
            updateOne: async (
              filter: Record<string, unknown>,
              update: Record<string, unknown>,
              ...rest: unknown[]
            ) => {
              const res = await col.updateOne(filter, update, ...(rest as []));
              const pgName =
                PG_TABLES_FOR_ROWS[name] ??
                (name === 'quests'
                  ? 'quests'
                  : name === LEASES
                    ? LEASES
                    : name === JOBS
                      ? JOBS
                      : name === 'offers'
                        ? 'offers'
                        : undefined);
              if (pgName) {
                const setObj =
                  (update.$set as Record<string, unknown> | undefined) ?? {};
                const incObj =
                  (update.$inc as Record<string, unknown> | undefined) ?? {};
                const tbl = pgTable(pgName, ctx.schema);
                const sets: ReturnType<typeof pgSql>[] = [];
                for (const [k, v] of Object.entries(setObj)) {
                  const colName = k.startsWith('provisional_scoring.')
                    ? k.replace('provisional_scoring.', 'provisional_scoring_')
                    : k === 'updatedAt'
                      ? 'updated_at'
                      : k === 'createdAt'
                        ? 'created_at'
                        : k;
                  if (
                    pgName === 'conversions' &&
                    colName === 'updated_at' &&
                    v instanceof Date
                  ) {
                    sets.push(
                      pgSql`updated_at = ${v.toISOString()}::timestamptz`,
                    );
                    sets.push(pgSql`updated_at_kind = ${'date'}`);
                    sets.push(
                      pgSql`updated_at_raw = ${JSON.stringify(jsonRaw(v))}::jsonb`,
                    );
                  } else if (
                    pgName === 'conversions' &&
                    colName === 'sale_amount' &&
                    typeof v === 'number'
                  ) {
                    sets.push(pgSql`sale_amount = ${String(v)}::numeric`);
                    sets.push(pgSql`sale_amount_kind = ${'number'}`);
                    sets.push(
                      pgSql`sale_amount_raw = ${JSON.stringify(v)}::jsonb`,
                    );
                  } else if (v instanceof Types.ObjectId) {
                    sets.push(pgSql`${pgRaw(colName)} = ${v.toHexString()}`);
                  } else if (v instanceof Date) {
                    sets.push(
                      pgSql`${pgRaw(colName)} = ${v.toISOString()}::timestamptz`,
                    );
                  } else if (typeof v === 'number') {
                    sets.push(pgSql`${pgRaw(colName)} = ${String(v)}::numeric`);
                  } else if (typeof v === 'boolean') {
                    sets.push(pgSql`${pgRaw(colName)} = ${v}::boolean`);
                  } else if (v === null) {
                    sets.push(pgSql`${pgRaw(colName)} = NULL`);
                  } else {
                    sets.push(pgSql`${pgRaw(colName)} = ${String(v)}`);
                  }
                }
                for (const [k, v] of Object.entries(incObj)) {
                  if (typeof v !== 'number') continue;
                  if (pgName === 'user_mycashbacks' && k === 'balance') {
                    sets.push(
                      pgSql`extra = jsonb_set(COALESCE(extra, '{}'::jsonb), '{balance}', to_jsonb((COALESCE((extra->>'balance')::numeric, 0) + ${String(v)}::numeric)))`,
                    );
                  } else {
                    sets.push(
                      pgSql`${pgRaw(k)} = COALESCE(${pgRaw(k)}, 0) + ${String(v)}::numeric`,
                    );
                  }
                }
                const whereParts: ReturnType<typeof pgSql>[] = [];
                if (filter._id)
                  whereParts.push(pgSql`id = ${hexId(filter._id)}`);
                if (filter.user_id)
                  whereParts.push(pgSql`user_id = ${hexId(filter.user_id)}`);
                if (filter.conversion_id)
                  whereParts.push(
                    pgSql`conversion_id = ${hexId(filter.conversion_id)}`,
                  );
                if (typeof filter.lease_key === 'string')
                  whereParts.push(pgSql`lease_key = ${filter.lease_key}`);
                if (sets.length > 0 && whereParts.length > 0) {
                  await ctx.db.execute(
                    pgSql`UPDATE ${tbl} SET ${sets.reduce((a, b) => pgSql`${a}, ${b}`)} WHERE ${whereParts.reduce((a, b) => pgSql`${a} AND ${b}`)}`,
                  );
                }
              }
              return res;
            },
          };
        },
      };
    };
    const connectionRef = () => connection;
    const flags = {
      QUEST_PROVISIONAL_SCORE_MODE: 'shadow',
      QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'true',
      QUEST_PROVISIONAL_SCORE_QUEST_IDS: SCOPE.quest_id,
    };
    const savedFlags = new Map<string, string | undefined>();
    const replayedNames = new Set<string>();
    const effectSources: Record<string, EffectSource> = {
      warnings: loggerWarningLog(),
      ...Object.fromEntries(
        ROWS.map((name) => {
          const inner = MONGO_ONLY_ROWS.has(name)
            ? changedRowsIn(connectionRef, name)
            : {
                begin: () =>
                  pgRowChanges(ctxRef(), PG_TABLES_FOR_ROWS[name]).begin(),
                end: async () => [],
              };
          if (MONGO_ONLY_ROWS.has(name)) {
            return [
              `rows:${name}`,
              {
                begin: () => inner.begin(),
                end: async () =>
                  labelFixtureDigests(
                    sortKeys(await inner.end()),
                    digestLabels,
                  ),
              } satisfies EffectSource,
            ];
          }
          let pgSource: EffectSource | undefined;
          return [
            `rows:${name}`,
            {
              begin: () => {
                pgSource = pgRowChanges(ctxRef(), PG_TABLES_FOR_ROWS[name], {
                  omitVersion: true,
                });
                return pgSource.begin();
              },
              end: async () =>
                labelFixtureDigests(
                  sortKeys(await pgSource!.end()),
                  digestLabels,
                ),
            } satisfies EffectSource,
          ];
        }),
      ),
    };

    const compensationExtras = new Map<string, Record<string, unknown>>();

    async function syncTablePgToMongo(
      pgTableName: string,
      mongoColName: string,
      pgTx: TransactionToken,
      session: ClientSession,
    ): Promise<void> {
      const tbl = pgTable(pgTableName, ctx.schema);
      const pgRows = await postgresExecutorOf(pgTx).query<
        Record<string, unknown>
      >(pgSql`SELECT * FROM ${tbl}`);
      const col = rawDb().collection(mongoColName);
      const prevDocs = await col
        .find({}, { session: session as never })
        .toArray();
      const prevVersionById = new Map<string, number>();
      for (const prev of prevDocs) {
        if (typeof prev.__v === 'number') {
          prevVersionById.set(hexId(prev._id), prev.__v);
        }
      }
      await col.deleteMany({}, { session: session as never });
      if (pgRows.length === 0) return;
      const docs = pgRows.map((r) => {
        const doc: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) {
          if (
            k === 'stored_absent_keys' ||
            k === 'stored_null_keys' ||
            k === 'extra' ||
            k.endsWith('_stored') ||
            k.endsWith('_is_null') ||
            (k.endsWith('_kind') && k !== 'event_kind') ||
            k.endsWith('_raw')
          ) {
            continue;
          }
          if (k === 'id') doc._id = new Types.ObjectId(String(v));
          else if (k === 'version') {
            if (v !== null) doc.__v = Number(v);
          } else if (k === 'created_at') {
            if (v !== null) doc.createdAt = v;
          } else if (k === 'updated_at') {
            if (v !== null) doc.updatedAt = v;
          } else if (
            k === 'quest_id' ||
            k === 'conversion_id' ||
            k === 'user_id'
          ) {
            if (v !== null) doc[k] = new Types.ObjectId(String(v));
          } else if (k === 'active_merchant_ids' && Array.isArray(v)) {
            doc[k] = v.map(Number);
          } else if (v !== null) {
            doc[k] =
              typeof v === 'string' &&
              /^(frozen_score|delta|fx_rate_to_thb|score|conversion_points|merchant_bonus_points|threshold_bonus_points|referral_points|social_points|merchant_id|epoch|projection_version|source_transition_version|replay_generation)$/.test(
                k,
              )
                ? Number(v)
                : v;
          }
        }
        if (doc.__v === undefined) {
          const prevV = prevVersionById.get(String(r.id));
          if (prevV !== undefined) {
            doc.__v = prevV;
          } else if (
            (mongoColName === EVENTS &&
              doc.event_kind !== 'operator_compensation' &&
              doc.event_kind !== 'operator_canary_legacy_seed') ||
            (mongoColName === STATES &&
              doc.reason !== 'legacy_rejected_canary') ||
            mongoColName === PROJECTIONS
          ) {
            doc.__v = 0;
          }
        }
        return doc;
      });
      await col.insertMany(docs, { session: session as never });
    }

    async function syncRollbackMongoToPg(
      pgTx: TransactionToken,
      session: ClientSession,
    ): Promise<void> {
      const pgDb = postgresExecutorOf(pgTx);
      // Sync events: insert any new Mongo events not yet in PG
      const mongoEvents = await rawDb()
        .collection(EVENTS)
        .find({}, { session: session as never })
        .toArray();
      const eventsTbl = pgTable(EVENTS, ctx.schema);
      const existingEvents = await pgDb.query<{ id: string }>(
        pgSql`SELECT id FROM ${eventsTbl}`,
      );
      const existingEventIds = new Set(existingEvents.map((e) => e.id));
      for (const ev of mongoEvents) {
        const id = hexId(ev._id);
        if (!existingEventIds.has(id)) {
          await pgDb.execute(pgSql`
          INSERT INTO ${eventsTbl} (
            id, event_key, quest_id, conversion_id, canonical_provider_identity,
            user_id, status, classification, reason, frozen_score, delta, epoch,
            fx_currency, fx_rate_to_thb, fx_source, fx_as_of, source_payload_hash,
            score_input_hash, score_conversion_at, observed_at, projection_version,
            event_kind, replay_generation, created_at, updated_at
          ) VALUES (
            ${id}, ${String(ev.event_key)}, ${hexId(ev.quest_id)}, ${hexId(ev.conversion_id)},
            ${String(ev.canonical_provider_identity)}, ${hexId(ev.user_id)},
            ${String(ev.status)}, ${String(ev.classification)}, ${String(ev.reason)},
            ${String(ev.frozen_score)}::numeric, ${String(ev.delta)}::numeric, ${Number(ev.epoch)}::int,
            ${String(ev.fx_currency)}, ${String(ev.fx_rate_to_thb)}::numeric, ${String(ev.fx_source)},
            ${isoDate(ev.fx_as_of)}::timestamptz, ${String(ev.source_payload_hash)},
            ${String(ev.score_input_hash)}, ${isoDate(ev.score_conversion_at)}::timestamptz,
            ${isoDate(ev.observed_at)}::timestamptz, ${Number(ev.projection_version)}::int,
            ${typeof ev.event_kind === 'string' ? ev.event_kind : null},
            ${typeof ev.replay_generation === 'number' ? ev.replay_generation : null}::int,
            ${isoDate(ev.createdAt)}::timestamptz, ${isoDate(ev.updatedAt)}::timestamptz
          )
        `);
          const extras: Record<string, unknown> = {};
          for (const k of [
            'compensates_event_key',
            'operation_run_id',
            'source_operation_run_id',
          ]) {
            if (ev[k] !== undefined) extras[k] = ev[k];
          }
          if (Object.keys(extras).length > 0)
            compensationExtras.set(id, extras);
        }
      }
      // Sync states & projections: replace PG rows from Mongo state
      for (const [colName, pgName] of [
        [STATES, STATES],
        [PROJECTIONS, PROJECTIONS],
      ] as const) {
        const mongoRows = await rawDb()
          .collection(colName)
          .find({}, { session: session as never })
          .toArray();
        const tbl = pgTable(pgName, ctx.schema);
        await pgDb.execute(pgSql`DELETE FROM ${tbl}`);
        for (const r of mongoRows) {
          if (pgName === STATES) {
            await pgDb.execute(pgSql`
            INSERT INTO ${tbl} (
              id, quest_id, conversion_id, canonical_provider_identity, user_id,
              projection_version, status, classification, reason, score_active,
              frozen_score, fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
              epoch, merchant_id, source_payload_hash, score_input_hash,
              score_conversion_at, last_observed_at, source_transition_version,
              created_at, updated_at
            ) VALUES (
              ${hexId(r._id)}, ${hexId(r.quest_id)}, ${hexId(r.conversion_id)},
              ${typeof r.canonical_provider_identity === 'string' ? r.canonical_provider_identity : null},
              ${hexId(r.user_id)}, ${Number(r.projection_version)}::int,
              ${String(r.status)}, ${typeof r.classification === 'string' ? r.classification : null},
              ${typeof r.reason === 'string' ? r.reason : null}, ${Boolean(r.score_active)},
              ${String(r.frozen_score)}::numeric, ${typeof r.fx_currency === 'string' ? r.fx_currency : null},
              ${r.fx_rate_to_thb !== undefined ? String(r.fx_rate_to_thb) : null}::numeric,
              ${typeof r.fx_source === 'string' ? r.fx_source : null},
              ${isoDate(r.fx_as_of)}::timestamptz, ${Number(r.epoch ?? 0)}::int,
              ${r.merchant_id !== undefined && r.merchant_id !== null ? String(r.merchant_id) : null}::bigint,
              ${String(r.source_payload_hash)},
              ${typeof r.score_input_hash === 'string' ? r.score_input_hash : null},
              ${isoDate(r.score_conversion_at)}::timestamptz, ${isoDate(r.last_observed_at)}::timestamptz,
              ${typeof r.source_transition_version === 'number' ? r.source_transition_version : null}::int,
              ${isoDate(r.createdAt)}::timestamptz, ${isoDate(r.updatedAt)}::timestamptz
            )
          `);
          } else {
            await pgDb.execute(pgSql`
            INSERT INTO ${tbl} (
              id, quest_id, user_id, projection_version, conversion_points,
              merchant_bonus_points, threshold_bonus_points, referral_points,
              social_points, score, active_merchant_ids, source_high_water,
              point_source_high_water, projected_at, created_at, updated_at
            ) VALUES (
              ${hexId(r._id)}, ${hexId(r.quest_id)}, ${hexId(r.user_id)},
              ${Number(r.projection_version)}::int,
              ${String(r.conversion_points ?? 0)}::numeric,
              ${String(r.merchant_bonus_points ?? 0)}::numeric,
              ${String(r.threshold_bonus_points ?? 0)}::numeric,
              ${String(r.referral_points ?? 0)}::numeric,
              ${String(r.social_points ?? 0)}::numeric,
              ${String(r.score ?? 0)}::numeric,
              ${Array.isArray(r.active_merchant_ids) ? r.active_merchant_ids.map(Number) : []}::bigint[],
              ${String(r.source_high_water ?? '')},
              ${String(r.point_source_high_water ?? '')},
              ${isoDate(r.projected_at)}::timestamptz,
              ${isoDate(r.createdAt)}::timestamptz,
              ${isoDate(r.updatedAt)}::timestamptz
            )
          `);
          }
        }
      }
    }

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(
        mongoUri!,
        `quest_score_p7_pg_${process.pid}`,
      );
      connection = await mongoose
        .createConnection(uri, {
          autoCreate: false,
          autoIndex: false,
          monitorCommands: true,
        })
        .asPromise();
      ctx = await startQuestScorePg('quest_score_p7_pg');
      pgOperator = new PostgresQuestProvisionalScoreOperatorAdapter(
        ctx.pool,
        ctx.schema,
      );
      pgEngine = new PostgresQuestProvisionalScoreEngineAdapter(
        ctx.pool,
        ctx.schema,
      );
      pgQueue = new PostgresQuestProvisionalScoreQueueAdapter(ctx.pool, {
        schema: ctx.schema,
      });
      pgUserRead = new PostgresUserReadAdapter(ctx.pool, ctx.schema);

      moduleRef = await Test.createTestingModule({
        imports: [operatorModule(uri)],
      })
        .overrideProvider(getConnectionToken())
        .useValue(connection)
        .overrideProvider(QuestProvisionalScoreOperatorPort)
        .useValue(pgOperator)
        .overrideProvider(QuestProvisionalScoreEnginePort)
        .useValue(pgEngine)
        .overrideProvider(QuestProvisionalScoreQueuePort)
        .useValue(pgQueue)
        .overrideProvider(UserReadPort)
        .useValue(pgUserRead)
        .compile();

      const resolvePgTx = (
        tx: TransactionToken | undefined,
      ): TransactionToken | undefined => {
        if (!tx) return undefined;
        try {
          const mongoSession = mongoSessionOf(tx);
          return sessionPgTx.get(mongoSession as unknown as object) ?? tx;
        } catch {
          return tx;
        }
      };
      const origOpExec = (
        pgOperator as unknown as {
          executor: (tx?: TransactionToken) => unknown;
        }
      ).executor.bind(pgOperator);
      (
        pgOperator as unknown as {
          executor: (tx?: TransactionToken) => unknown;
        }
      ).executor = (tx?: TransactionToken) => origOpExec(resolvePgTx(tx));

      runtime = moduleRef.get(QuestProvisionalScoreOperatorRuntime);
      coordinator = moduleRef.get(QuestProvisionalScoreCoordinator);
      const scoreService = moduleRef.get(QuestProvisionalScoreService);

      const realUpsertProj = pgEngine.upsertProjection.bind(pgEngine);
      pgEngine.upsertProjection = async (filter, update, tx) => {
        if (!filter._id) {
          const existing = (await pgEngine.findProjection(filter, tx)) as {
            _id?: unknown;
          } | null;
          if (existing?._id) {
            return realUpsertProj({ ...filter, _id: existing._id }, update, tx);
          }
        }
        return realUpsertProj(filter, update, tx);
      };

      const realApply = scoreService.applyPreparedInSession.bind(scoreService);
      jest
        .spyOn(scoreService, 'applyPreparedInSession')
        .mockImplementation(async (prepared, session) => {
          const pgTx = sessionPgTx.get(session as object);
          const res = await realApply(prepared, (pgTx ?? session) as never);
          if (pgTx) {
            await syncTablePgToMongo(STATES, STATES, pgTx, session as never);
            await syncTablePgToMongo(EVENTS, EVENTS, pgTx, session as never);
            await syncTablePgToMongo(
              PROJECTIONS,
              PROJECTIONS,
              pgTx,
              session as never,
            );
          }
          return res;
        });

      const realRebuild =
        scoreService.rebuildUserProjectionInSession.bind(scoreService);
      jest
        .spyOn(scoreService, 'rebuildUserProjectionInSession')
        .mockImplementation(async (q, userId, version, observedAt, session) => {
          const pgTx = sessionPgTx.get(session as object);
          const res = await realRebuild(
            q,
            userId,
            version,
            observedAt,
            (pgTx ?? session) as never,
          );
          if (pgTx) {
            await syncTablePgToMongo(
              PROJECTIONS,
              PROJECTIONS,
              pgTx,
              session as never,
            );
          }
          return res;
        });

      const realLegacySeed = pgOperator.insertLegacyCanarySeed.bind(pgOperator);
      jest
        .spyOn(pgOperator, 'insertLegacyCanarySeed')
        .mockImplementation(async (seed, tx) => {
          const res = await realLegacySeed(seed, tx);
          let session: ClientSession | undefined;
          if (tx) {
            try {
              session = mongoSessionOf(tx) as unknown as ClientSession;
            } catch {
              session = undefined;
            }
          }
          const pgTx = resolvePgTx(tx);
          if (pgTx && session) {
            await syncTablePgToMongo(STATES, STATES, pgTx, session as never);
            await syncTablePgToMongo(EVENTS, EVENTS, pgTx, session as never);
          }
          return res;
        });

      const realRollbackBatch = runtime.rollbackBatch.bind(runtime);
      jest
        .spyOn(runtime, 'rollbackBatch')
        .mockImplementation(async (artifact, plan, session) => {
          const res = await realRollbackBatch(artifact, plan, session);
          const pgTx = sessionPgTx.get(session as object);
          if (pgTx) {
            await syncRollbackMongoToPg(pgTx, session as never);
          }
          return res;
        });

      digestLabels = fixtureDigestLabels(coordinator);
      for (const model of QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS) {
        await connection.model(model.name).createCollection();
        await connection.model(model.name).createIndexes();
      }
      for (const name of [
        CURSORS,
        JOURNAL,
        ROLLBACKS,
        OPERATIONS,
        'withdraws',
        'usermycashbacks',
      ]) {
        await db().createCollection(name);
      }
      for (const index of QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES) {
        if (
          ![CURSORS, JOURNAL, ROLLBACKS, OPERATIONS].includes(index.collection)
        ) {
          continue;
        }
        await db()
          .collection(index.collection)
          .createIndex(index.key, {
            name: index.name,
            unique: index.unique,
            ...(index.partialFilterExpression
              ? { partialFilterExpression: index.partialFilterExpression }
              : {}),
          });
      }
    });

    beforeEach(async () => {
      compensationExtras.clear();
      for (const [key, value] of Object.entries(flags)) {
        savedFlags.set(key, process.env[key]);
        process.env[key] = value;
      }
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'queueMicrotask',
          'setTimeout',
          'setInterval',
        ],
      });
      for (const entry of await db().listCollections().toArray()) {
        if (entry.type === 'collection' && !entry.name.startsWith('system.')) {
          await rawDb().collection(entry.name).deleteMany({});
        }
      }
      await clearQuestScorePgTables(ctx);
      await db()
        .collection('quests')
        .insertOne(quest() as unknown as Record<string, unknown>);
    });

    afterEach(() => {
      jest.useRealTimers();
      for (const [key, value] of savedFlags) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      savedFlags.clear();
    });

    afterAll(async () => {
      try {
        const recordedNames = listRecordedStepNames(RECORDINGS_DIR);
        const unreplayed = recordedNames.filter((n) => !replayedNames.has(n));
        checkEveryStepReplayed(unreplayed, RECORDINGS, jestRunFilter());
      } finally {
        await connection?.dropDatabase();
        await moduleRef?.close();
        await connection?.close();
        await ctx?.close();
      }
    });

    async function step(
      name: string,
      call: Record<string, unknown>,
      run: () => Promise<unknown>,
    ): Promise<void> {
      replayedNames.add(name);
      replayableObjectIds(Number(name.slice(0, 2)));
      for (const source of Object.values(effectSources)) {
        await source.begin();
      }
      let output: Record<string, unknown>;
      try {
        output = { status: 'resolved', value: await run() };
      } catch (error) {
        if (!(error instanceof Error) || 'matcherResult' in error) throw error;
        const code =
          'code' in error && typeof error.code === 'number' ? error.code : null;
        const message = error.message.replaceAll(
          rawDb().databaseName,
          '<fixture-db>',
        );
        output = { status: 'rejected', name: error.name, code, message };
      }
      const liveEffects: Record<string, unknown> = {};
      for (const [key, source] of Object.entries(effectSources)) {
        let val = await source.end();
        if (key === `rows:${EVENTS}` && Array.isArray(val)) {
          val = labelFixtureDigests(
            val.map((item: { op: string; row: Record<string, unknown> }) => {
              const id = (item.row?._id as { $oid?: string } | undefined)?.$oid;
              const extras = id ? compensationExtras.get(id) : undefined;
              return extras
                ? { op: item.op, row: sortKeys({ ...item.row, ...extras }) }
                : item;
            }),
            digestLabels,
          );
        }
        liveEffects[key] = val;
      }
      const labeledOutput = labelFixtureDigests(output, digestLabels);
      const recorded = readRecordedStep(RECORDINGS_DIR, name);
      const recordedEffects = Object.fromEntries(
        Object.entries(recorded.effects).filter(([k]) => k !== 'commands'),
      );
      expect({
        output: JSON.parse(JSON.stringify(labeledOutput)),
        effects: JSON.parse(JSON.stringify(liveEffects)),
      }).toStrictEqual({
        output: recorded.output,
        effects: recordedEffects,
      });
    }

    function inspect(
      action: QuestScoreAction = 'backfill',
      runId = RUN,
      limit = 10,
    ): Promise<QuestScoreInspection> {
      return runtime.inspect({ action, quest: quest(), runId, limit });
    }

    async function transact<T>(
      run: (session: ClientSession) => Promise<T>,
    ): Promise<T> {
      return ctx.tx.run(async (pgTx) => {
        const session = connection.getClient().startSession();
        sessionPgTx.set(session, pgTx);
        try {
          return await session.withTransaction(() =>
            run(session as unknown as ClientSession),
          );
        } finally {
          sessionPgTx.delete(session);
          await session.endSession();
        }
      });
    }

    async function seedMoneyBoundary(): Promise<void> {
      await db()
        .collection('users')
        .insertOne({
          _id: MEMBER,
          wallet_frozen: false,
          withdraw_lock_seq: 7,
          mycashback_linked_ids: [CASHBACK],
        });
      await db().collection('withdraws').insertOne({
        _id: WALLET,
        user_id: MEMBER,
        amount_total: 1200,
        amount_net: 1100,
        status: 'paid',
        currency: 'THB',
        mycashback_id: CASHBACK,
        updatedAt: OBSERVED,
      });
      await db().collection('usermycashbacks').insertOne({
        _id: CASHBACK,
        balance: 450,
        binded: true,
        updatedAt: OBSERVED,
      });
    }

    async function seedReferralProjection(): Promise<void> {
      await seedMoneyBoundary();
      await db().collection(PROJECTIONS).insertOne(projection(10, MEMBER));
      await seedReferralPoints();
    }

    async function seedReferralPoints(): Promise<void> {
      await db().collection('points').insertOne({
        _id: POINT,
        user_id: MEMBER,
        point: 25,
        type: 'add',
        action: 'referral',
        createdAt: OBSERVED,
        updatedAt: OBSERVED,
        idempotency_key: 'fixture-referral',
      });
    }

    async function prepareApply(action: QuestScoreAction = 'backfill') {
      return plan(action, RUN, await inspect(action));
    }

    async function applySource(): Promise<QuestScoreOperatorApplyArtifact> {
      const source = await prepareApply();
      const result = await transact((session) =>
        runtime.applyBatch(source, session),
      );
      return {
        action: 'backfill',
        run_id: RUN,
        quest_id: SCOPE.quest_id,
        plan_checksum: source.plan_checksum,
        artifact_checksum: 'fixture-artifact',
        journal_count: result.journal_count,
        journal_manifest_hash: result.journal_manifest_hash,
      };
    }

    async function applySourceWithProjectionId(projectionId: Types.ObjectId) {
      const engine = moduleRef.get(QuestProvisionalScoreEnginePort);
      const upsert = engine.upsertProjection.bind(engine);
      // MongoDB generates the upsert ID on the server. Pin it during setup so
      // the rollback records stable journal hashes and the deleted row.
      const pinnedId = jest
        .spyOn(engine, 'upsertProjection')
        .mockImplementation((filter, update, tx) =>
          upsert({ ...filter, _id: projectionId }, update, tx),
        );
      try {
        return await applySource();
      } finally {
        pinnedId.mockRestore();
      }
    }

    async function prepareRollback(artifact: QuestScoreOperatorApplyArtifact) {
      const inspection = await runtime.inspectRollback(artifact, ROLLBACK_RUN);
      return plan('rollback', ROLLBACK_RUN, inspection);
    }

    async function expectStableMoneyRows(): Promise<void> {
      expect(
        await db().collection('users').findOne({ _id: MEMBER }),
      ).toMatchObject({
        withdraw_lock_seq: 7,
        wallet_frozen: false,
      });
      expect(
        await db().collection('points').findOne({ _id: POINT }),
      ).toMatchObject({ point: 25 });
      expect(
        await db().collection('withdraws').findOne({ _id: WALLET }),
      ).toMatchObject({ amount_net: 1100 });
      expect(
        await db().collection('usermycashbacks').findOne({ _id: CASHBACK }),
      ).toMatchObject({ balance: 450 });
    }

    it('01 refuses an operator call with the runtime disabled', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
      await step('01-runtime-disabled', { action: 'backfill' }, () =>
        inspect(),
      );
    });

    it('02 refuses a runtime call without the exact quest allowlist', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = String(OTHER_QUEST);
      await step('02-quest-not-allowlisted', { action: 'backfill' }, () =>
        inspect(),
      );
    });

    it('03 filters and ranks the current board while selecting point-only members', async () => {
      await seedReferralProjection();
      await db()
        .collection('users')
        .insertOne({ _id: SECOND_MEMBER, id_firebase: 'fixture-other' });
      await db()
        .collection(PROJECTIONS)
        .insertMany([
          projection(11, GONE_MEMBER, 900),
          { ...projection(12, SECOND_MEMBER, 800), quest_id: OTHER_QUEST },
          {
            ...projection(13, SECOND_MEMBER, 700),
            projection_version: POLICY_VERSION + 1,
          },
          projection(14, SECOND_MEMBER, 30),
        ]);
      await db()
        .collection('points')
        .insertMany([
          {
            _id: id(15),
            user_id: GONE_MEMBER,
            point: 300,
            type: 'add',
            action: 'referral',
            createdAt: OBSERVED,
          },
          {
            _id: id(16),
            user_id: SECOND_MEMBER,
            point: 300,
            type: 'remove',
            action: 'referral',
            createdAt: OBSERVED,
          },
          {
            _id: id(17),
            user_id: SECOND_MEMBER,
            point: 45,
            type: 'add',
            action: 'reward_quest_social_demo',
            updatedAt: OBSERVED,
          },
        ]);
      await step(
        '03-point-only-and-ranked-board',
        { action: 'backfill', limit: 1 },
        async () => {
          const answer = await inspect('backfill', RUN, 1);
          expect(answer).toMatchObject({
            counts: { eligible: 1 },
            pointer_lag: 2,
            complete: false,
          });
          expect(answer.ranked_rows?.map((row) => row.score)).toEqual([30]);
          return answer;
        },
      );
    });

    it('04 uses the latest uncompensated cursor for resume', async () => {
      await db()
        .collection('users')
        .insertMany([
          { _id: MEMBER, id_firebase: 'fixture-member' },
          { _id: SECOND_MEMBER, id_firebase: 'fixture-other' },
        ]);
      await db()
        .collection('conversions')
        .insertMany([
          conversion(6),
          conversion(30, SECOND_MEMBER),
          {
            ...conversion(31, SECOND_MEMBER),
            datetime_conversion: new Date(SCOPE.window_end_exclusive_at),
          },
        ]);
      const cursor = {
        quest_id: QUEST,
        action: 'backfill',
        source_high_water: {
          created_at: conversion(6).datetime_conversion,
          id: CONVERSION,
        },
        conversion_source_exhausted: false,
      };
      await db()
        .collection(CURSORS)
        .insertMany([
          { ...cursor, _id: id(40), run_id: 'cursor-40', created_at: OBSERVED },
          {
            ...cursor,
            _id: id(41),
            run_id: 'cursor-41',
            created_at: NOW,
            rolled_back_at: NOW,
            conversion_source_exhausted: true,
          },
          {
            ...cursor,
            _id: id(42),
            run_id: 'cursor-42',
            created_at: NOW,
            quest_id: OTHER_QUEST,
            conversion_source_exhausted: true,
          },
          {
            ...cursor,
            _id: id(43),
            run_id: 'cursor-43',
            created_at: NOW,
            action: 'gap-scan',
            conversion_source_exhausted: true,
          },
        ]);
      await step(
        '04-resume-active-cursor',
        { action: 'resume', limit: 10 },
        async () => {
          const answer = await inspect('resume');
          expect(answer.counts.eligible).toBe(1);
          return answer;
        },
      );
    });

    it('05 refuses reconciliation without a completed lease cycle', async () => {
      await step(
        '05-reconciliation-without-cycle',
        { action: 'reconcile' },
        () => inspect('reconcile'),
      );
    });

    it('06 refuses a reconciliation cycle already used by an immutable receipt', async () => {
      await db()
        .collection(LEASES)
        .insertOne({
          _id: id(50),
          lease_key: LEASE_KEY,
          last_reconciliation_at: OBSERVED,
        });
      await db()
        .collection(OPERATIONS)
        .insertOne({
          _id: id(51),
          action: 'reconcile',
          status: 'completed',
          authoritative_reconciliation_completed_at: OBSERVED,
        });
      await step(
        '06-reconciliation-reused-cycle',
        { action: 'reconcile' },
        () => inspect('reconcile'),
      );
    });

    it('07 reports pending, failed and quarantined reconciliation jobs', async () => {
      await db()
        .collection(LEASES)
        .insertOne({
          _id: id(52),
          lease_key: LEASE_KEY,
          last_reconciliation_at: OBSERVED,
        });
      await db()
        .collection(JOBS)
        .insertMany(
          ['pending', 'leased', 'retryable', 'quarantined', 'done'].map(
            (status, index) => ({
              _id: id(53 + index),
              job_key: `p7-job-${index}`,
              quest_id: QUEST,
              status,
            }),
          ),
        );
      await db()
        .collection(JOBS)
        .insertOne({
          _id: id(58),
          job_key: 'p7-other-job',
          quest_id: OTHER_QUEST,
          status: 'quarantined',
        });
      await step(
        '07-reconciliation-job-counts',
        { action: 'reconcile' },
        async () => {
          const answer = await inspect('reconcile');
          expect(answer).toMatchObject({
            pointer_lag: 3,
            failed_jobs: 1,
            unexplained_quarantine: 1,
            complete: false,
          });
          return answer;
        },
      );
    });

    it('08 refuses apply after a withdrawal-lock counter changes', async () => {
      await seedReferralProjection();
      const batch = await prepareApply();
      await db()
        .collection('users')
        .updateOne({ _id: MEMBER }, { $inc: { withdraw_lock_seq: 1 } });
      await step(
        '08-apply-money-boundary-drift',
        { action: 'applyBatch', run_id: RUN },
        () => transact((session) => runtime.applyBatch(batch, session)),
      );
      expect(await db().collection(JOURNAL).countDocuments()).toBe(0);
    });

    it('09 refuses apply after a fallback offer changes', async () => {
      await seedReferralProjection();
      const batch = await prepareApply();
      await db()
        .collection('offers')
        .insertOne({ _id: id(59), merchant_id: '101', extra_point: 2 });
      await step(
        '09-apply-economics-drift',
        { action: 'applyBatch', run_id: RUN },
        () => transact((session) => runtime.applyBatch(batch, session)),
      );
    });

    it('10 commits a point-only projection and its immutable journal', async () => {
      await seedReferralProjection();
      const batch = await prepareApply();
      await step(
        '10-apply-point-only',
        { action: 'applyBatch', run_id: RUN },
        async () => {
          const answer = await transact((session) =>
            runtime.applyBatch(batch, session),
          );
          expect(answer.journal_count).toBe(1);
          return answer;
        },
      );
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ referral_points: 25, score: 25 });
      await expectStableMoneyRows();
    });

    it('11 aborts projection and journal writes when the server refuses the cursor insert', async () => {
      await seedReferralProjection();
      const batch = await prepareApply();
      await db().dropCollection(CURSORS);
      await db().createCollection(CURSORS, { viewOn: 'quests', pipeline: [] });
      try {
        await step(
          '11-apply-cursor-refused',
          { action: 'applyBatch', run_id: RUN },
          () => transact((session) => runtime.applyBatch(batch, session)),
        );
        expect(
          await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
        ).toMatchObject({ score: 0 });
        expect(await db().collection(JOURNAL).countDocuments()).toBe(0);
        await expectStableMoneyRows();
      } finally {
        await db().dropCollection(CURSORS);
        await db().createCollection(CURSORS);
        await db()
          .collection(CURSORS)
          .createIndex(
            { run_id: 1 },
            { name: 'uniq_quest_score_operator_cursor', unique: true },
          );
      }
    });

    it('12 refuses rollback when the stored projection no longer matches the journal', async () => {
      await seedReferralProjection();
      replayableObjectIds(90);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      await db()
        .collection(PROJECTIONS)
        .updateOne({ user_id: MEMBER }, { $set: { score: 26 } });
      await step(
        '12-rollback-postimage-drift',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
    });

    it('13 restores a point-only projection and marks its cursor as compensated', async () => {
      await seedReferralProjection();
      replayableObjectIds(91);
      const artifact = await applySource();
      await step(
        '13-inspect-and-rollback-projection',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        async () => {
          const rollback = await prepareRollback(artifact);
          const answer = await transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          );
          return { inspection: rollback.inspection, answer };
        },
      );
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 0 });
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(1);
      expect(
        await db().collection(CURSORS).findOne({ run_id: RUN }),
      ).toMatchObject({ rollback_run_id: ROLLBACK_RUN, rolled_back_at: NOW });
      await expectStableMoneyRows();
    });

    it('14 aborts the restore and its compensation row when a later cursor exists', async () => {
      await seedReferralProjection();
      replayableObjectIds(92);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      await db()
        .collection(CURSORS)
        .insertOne({
          _id: id(60),
          run_id: 'later-run',
          quest_id: QUEST,
          action: 'resume',
          created_at: new Date(NOW.getTime() + 1000),
        });
      await step(
        '14-rollback-later-cursor',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 25 });
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
      expect(
        await db().collection(CURSORS).findOne({ run_id: RUN }),
      ).not.toHaveProperty('rolled_back_at');
      await expectStableMoneyRows();
    });
    it('15 reconciles a clean cycle and commits the cursor on the caller session', async () => {
      await db()
        .collection(LEASES)
        .insertOne({
          _id: id(61),
          lease_key: LEASE_KEY,
          last_reconciliation_at: OBSERVED,
        });
      const batch = await prepareApply('reconcile');
      await step(
        '15-apply-clean-reconciliation',
        { action: 'reconcile' },
        async () => {
          const answer = await transact((session) =>
            runtime.applyBatch(batch, session),
          );
          expect(answer).toMatchObject({
            complete: true,
            pointer_lag: 0,
            journal_count: 0,
          });
          return answer;
        },
      );
      expect(
        await db().collection(CURSORS).countDocuments({ run_id: RUN }),
      ).toBe(1);
    });

    it('16 refuses reconciliation apply if the lease timestamp advances', async () => {
      await db()
        .collection(LEASES)
        .insertOne({
          _id: id(62),
          lease_key: LEASE_KEY,
          last_reconciliation_at: OBSERVED,
        });
      const batch = await prepareApply('reconcile');
      await db()
        .collection(LEASES)
        .updateOne(
          { lease_key: LEASE_KEY },
          { $set: { last_reconciliation_at: NOW } },
        );
      await step('16-reconciliation-lease-drift', { action: 'reconcile' }, () =>
        transact((session) => runtime.applyBatch(batch, session)),
      );
      expect(await db().collection(CURSORS).countDocuments()).toBe(0);
    });

    it('17 refuses reconciliation apply when a pending job appears after planning', async () => {
      await db()
        .collection(LEASES)
        .insertOne({
          _id: id(63),
          lease_key: LEASE_KEY,
          last_reconciliation_at: OBSERVED,
        });
      const batch = await prepareApply('reconcile');
      await db()
        .collection(JOBS)
        .insertOne({
          _id: id(64),
          quest_id: QUEST,
          job_key: 'fixture-pending',
          status: 'pending',
        });
      await step('17-reconciliation-job-drift', { action: 'reconcile' }, () =>
        transact((session) => runtime.applyBatch(batch, session)),
      );
      expect(await db().collection(CURSORS).countDocuments()).toBe(0);
    });

    async function seedConversionBatch(): Promise<void> {
      await seedMoneyBoundary();
      await db().collection(PROJECTIONS).insertOne(projection(10, MEMBER));
      await db().collection('conversions').insertOne(conversion(6));
    }

    it('18 applies a conversion and journals its event, state and projection together', async () => {
      await seedConversionBatch();
      const batch = await prepareApply();
      expect(batch.inspection.counts.eligible).toBe(1);
      await step(
        '18-apply-conversion',
        { action: 'applyBatch', run_id: RUN },
        async () => {
          const answer = await transact((session) =>
            runtime.applyBatch(batch, session),
          );
          expect(answer).toMatchObject({
            counts: { events: 1, states: 1 },
            journal_count: 1,
          });
          return answer;
        },
      );
      expect(
        await db().collection(STATES).findOne({ conversion_id: CONVERSION }),
      ).toMatchObject({ frozen_score: 100, score_active: true });
      expect(
        await db().collection(JOURNAL).countDocuments({ kind: 'conversion' }),
      ).toBe(1);
    });

    it('19 rolls back a conversion, removes its new state and writes a compensation event', async () => {
      await seedConversionBatch();
      replayableObjectIds(93);
      const artifact = await applySource();
      await step(
        '19-rollback-conversion',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        async () => {
          const rollback = await prepareRollback(artifact);
          return transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          );
        },
      );
      expect(
        await db()
          .collection(STATES)
          .countDocuments({ conversion_id: CONVERSION }),
      ).toBe(0);
      expect(
        await db()
          .collection(EVENTS)
          .findOne({ event_kind: 'operator_compensation' }),
      ).toMatchObject({ delta: -100, conversion_id: CONVERSION });
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 0 });
    });

    it('20 refuses conversion rollback if its immutable source event drifted', async () => {
      await seedConversionBatch();
      replayableObjectIds(94);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      await db()
        .collection(EVENTS)
        .updateOne({ conversion_id: CONVERSION }, { $set: { delta: 101 } });
      await step(
        '20-rollback-source-event-drift',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(
        await db()
          .collection(STATES)
          .countDocuments({ conversion_id: CONVERSION }),
      ).toBe(1);
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
    });

    it('21 refuses rollback after a linked cashback balance changes', async () => {
      await seedReferralProjection();
      replayableObjectIds(95);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      await db()
        .collection('usermycashbacks')
        .updateOne({ _id: CASHBACK }, { $inc: { balance: 1 } });
      await step(
        '21-rollback-money-boundary-drift',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 25 });
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
    });

    it('22 refuses to inspect a source run with no preimages or compensation', async () => {
      const artifact = {
        action: 'backfill',
        run_id: RUN,
        quest_id: SCOPE.quest_id,
        plan_checksum: 'fixture-plan',
        artifact_checksum: 'fixture-artifact',
        journal_count: 0,
        journal_manifest_hash: questScoreJournalEvidence([])
          .journalManifestHash,
      } as const;
      await step(
        '22-inspect-missing-journal',
        { action: 'inspectRollback', source_run_id: RUN },
        () => runtime.inspectRollback(artifact, ROLLBACK_RUN),
      );
    });

    it('23 rejects a second rollback without adding any compensation', async () => {
      await seedReferralProjection();
      replayableObjectIds(96);
      const artifact = await applySource();
      const original = await prepareRollback(artifact);
      await transact((session) =>
        runtime.rollbackBatch(artifact, original, session),
      );
      await step(
        '23-rollback-retry',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN, attempt: 2 },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, original, session),
          ),
      );
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(1);
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 0 });
    });

    it('24 gap-scan ignores the current hash and selects the stale hash', async () => {
      await seedConversionBatch();
      await db()
        .collection('users')
        .insertOne({ _id: SECOND_MEMBER, id_firebase: 'fixture-other' });
      const current = conversion(6);
      const stale = conversion(30, SECOND_MEMBER);
      await db().collection('conversions').insertOne(stale);
      const state = {
        quest_id: QUEST,
        projection_version: POLICY_VERSION,
        score_active: true,
      };
      await db()
        .collection(STATES)
        .insertMany([
          {
            ...state,
            _id: id(65),
            conversion_id: current._id,
            source_payload_hash: coordinator.sourcePayloadHash(current),
          },
          {
            ...state,
            _id: id(66),
            conversion_id: stale._id,
            source_payload_hash: 'stale-hash',
          },
          {
            ...state,
            _id: id(67),
            conversion_id: stale._id,
            quest_id: OTHER_QUEST,
            source_payload_hash: coordinator.sourcePayloadHash(stale),
          },
          {
            ...state,
            _id: id(68),
            conversion_id: stale._id,
            projection_version: POLICY_VERSION + 1,
            source_payload_hash: coordinator.sourcePayloadHash(stale),
          },
        ]);
      await step(
        '24-gap-scan-stale-source',
        { action: 'gap-scan' },
        async () => {
          const answer = await inspect('gap-scan');
          expect(answer).toMatchObject({
            counts: { eligible: 1, states: 2 },
            pointer_lag: 1,
          });
          return answer;
        },
      );
    });

    async function seedCanary(): Promise<void> {
      await seedMoneyBoundary();
      await db().collection(PROJECTIONS).insertOne(projection(10, MEMBER));
      await db()
        .collection('conversions')
        .insertMany([
          conversion(6),
          conversion(70),
          conversion(71, MEMBER, 'paid'),
          conversion(72, MEMBER, 'rejected'),
          conversion(73, MEMBER, 'yet_to_consume'),
        ]);
      await db()
        .collection('points')
        .insertMany([
          {
            _id: id(74),
            user_id: MEMBER,
            conversion_id: 6,
            action: 'purchase',
            type: 'add',
            point: 100,
            createdAt: OBSERVED,
            updatedAt: OBSERVED,
          },
          {
            _id: id(75),
            user_id: MEMBER,
            conversion_id: 72,
            action: 'purchase',
            type: 'add',
            point: 44,
            createdAt: OBSERVED,
            updatedAt: OBSERVED,
          },
          {
            _id: id(76),
            user_id: MEMBER,
            conversion_id: 72,
            action: 'purchase',
            type: 'remove',
            point: 44,
            createdAt: OBSERVED,
            updatedAt: OBSERVED,
          },
        ]);
    }

    it('25 plans and applies the five-class canary with the legacy rejected seed and replay', async () => {
      await seedCanary();
      await step(
        '25-legacy-canary-apply',
        { action: 'canary', limit: 5 },
        async () => {
          const inspection = await inspect('canary', RUN, 5);
          const batch = plan('canary', RUN, inspection);
          const answer = await transact((session) =>
            runtime.applyBatch(batch, session),
          );
          expect(answer).toMatchObject({
            counts: { events: 6, states: 5 },
            journal_count: 6,
          });
          return { inspection, answer };
        },
      );
      expect(
        await db()
          .collection(STATES)
          .findOne({ conversion_id: id(72) }),
      ).toMatchObject({ score_active: false, frozen_score: 44 });
      expect(
        await db()
          .collection(EVENTS)
          .findOne({ conversion_id: id(72), delta: -44 }),
      ).toBeTruthy();
      expect(await db().collection('points').countDocuments()).toBe(3);
    });

    it('26 refuses a canary when a legacy Point is attributed to another member', async () => {
      await seedCanary();
      await db()
        .collection('points')
        .updateOne({ _id: id(75) }, { $set: { user_id: SECOND_MEMBER } });
      await step(
        '26-canary-conflicting-point-owner',
        { action: 'canary', limit: 5 },
        () => inspect('canary', RUN, 5),
      );
    });

    it('27 refuses resume when only compensated or unrelated cursors exist', async () => {
      await db()
        .collection(CURSORS)
        .insertMany([
          {
            _id: id(77),
            run_id: 'compensated',
            quest_id: QUEST,
            action: 'backfill',
            created_at: NOW,
            rolled_back_at: NOW,
          },
          {
            _id: id(78),
            run_id: 'different-quest',
            quest_id: OTHER_QUEST,
            action: 'backfill',
            created_at: NOW,
          },
        ]);
      await step('27-resume-without-watermark', { action: 'resume' }, () =>
        inspect('resume'),
      );
    });

    it('28 refuses a source run whose journal checksum differs from the artifact', async () => {
      await seedReferralProjection();
      replayableObjectIds(98);
      const artifact = await applySource();
      await db()
        .collection(JOURNAL)
        .updateOne({ source_run_id: RUN }, { $set: { sequence: 5 } });
      await step(
        '28-rollback-journal-manifest-drift',
        { action: 'inspectRollback', source_run_id: RUN },
        () => runtime.inspectRollback(artifact, ROLLBACK_RUN),
      );
    });

    it('29 reports an already-compensated source with an empty journal', async () => {
      const artifact = {
        action: 'backfill',
        run_id: RUN,
        quest_id: SCOPE.quest_id,
        plan_checksum: 'fixture-plan',
        artifact_checksum: 'fixture-artifact',
        journal_count: 0,
        journal_manifest_hash: questScoreJournalEvidence([])
          .journalManifestHash,
      } as const;
      await db()
        .collection(ROLLBACKS)
        .insertOne({
          _id: id(79),
          rollback_run_id: ROLLBACK_RUN,
          source_run_id: RUN,
          source_journal_id: id(80),
          restored_projection_hash: artifact.journal_manifest_hash,
          created_at: OBSERVED,
        });
      await step(
        '29-already-compensated-source',
        { action: 'rollbackBatch', source_run_id: RUN },
        async () => {
          const rollback = await prepareRollback(artifact);
          const answer = await transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          );
          expect(answer).toStrictEqual(rollback.inspection);
          expect(answer).toMatchObject({
            complete: true,
            counts: { eligible: 0 },
          });
          return answer;
        },
      );
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(1);
    });

    it('30 uses journal scope when the source cursor is missing and aborts the restore', async () => {
      await seedReferralProjection();
      replayableObjectIds(99);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      await db().collection(CURSORS).deleteOne({ run_id: RUN });
      await step(
        '30-rollback-missing-source-cursor',
        { action: 'rollbackBatch', source_run_id: RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 25 });
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
    });

    it('31 replaces an existing conversion state with the journaled preimage', async () => {
      await seedConversionBatch();
      replayableObjectIds(100);
      await applySource();
      jest.setSystemTime(new Date(NOW.getTime() + 1000));
      await db()
        .collection('conversions')
        .updateOne(
          { _id: CONVERSION },
          {
            $set: {
              sale_amount: REVISED_SALE_AMOUNT,
              lifecycle_transition_version: 2,
              updatedAt: NOW,
            },
          },
        );
      const revised = plan(
        'backfill',
        REVISED_RUN,
        await inspect('backfill', REVISED_RUN),
      );
      const applied = await transact((session) =>
        runtime.applyBatch(revised, session),
      );
      expect(
        await db().collection(STATES).findOne({ conversion_id: CONVERSION }),
      ).toMatchObject({ frozen_score: 150 });
      const artifact = {
        action: 'backfill',
        run_id: REVISED_RUN,
        quest_id: SCOPE.quest_id,
        plan_checksum: revised.plan_checksum,
        artifact_checksum: 'fixture-revised-artifact',
        journal_count: applied.journal_count,
        journal_manifest_hash: applied.journal_manifest_hash,
      } as const;
      await step(
        '31-rollback-existing-state',
        { action: 'rollbackBatch', source_run_id: REVISED_RUN },
        async () => {
          const rollback = await prepareRollback(artifact);
          return transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          );
        },
      );
      expect(
        await db().collection(STATES).findOne({ conversion_id: CONVERSION }),
      ).toMatchObject({ frozen_score: 100, source_transition_version: 1 });
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 100 });
    });

    it('32 deletes only the projection created by the conversion apply', async () => {
      await seedMoneyBoundary();
      await db().collection('conversions').insertOne(conversion(6));
      const otherProjection = projection(11, SECOND_MEMBER, 40);
      await db().collection(PROJECTIONS).insertOne(otherProjection);
      replayableObjectIds(101);
      const artifact = await applySourceWithProjectionId(id(12));
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 100 });

      await step(
        '32-rollback-deletes-new-projection',
        { action: 'rollbackBatch', run_id: ROLLBACK_RUN },
        async () => {
          const rollback = await prepareRollback(artifact);
          return transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          );
        },
      );
      expect(await db().collection(PROJECTIONS).find().toArray()).toEqual([
        otherProjection,
      ]);
    });

    it('33 preserves the new point-only projection when rollback aborts after deletion', async () => {
      await seedMoneyBoundary();
      await seedReferralPoints();
      replayableObjectIds(102);
      const artifact = await applySource();
      const rollback = await prepareRollback(artifact);
      const memberFilter = { user_id: MEMBER };
      const appliedProjection = await db()
        .collection(PROJECTIONS)
        .findOne(memberFilter);
      expect(appliedProjection).toMatchObject({ score: 25 });
      await db().collection(CURSORS).deleteOne({ run_id: RUN });

      await step(
        '33-aborted-rollback-keeps-new-projection',
        { action: 'rollbackBatch', source_run_id: RUN },
        () =>
          transact((session) =>
            runtime.rollbackBatch(artifact, rollback, session),
          ),
      );
      expect(await db().collection(PROJECTIONS).findOne(memberFilter)).toEqual(
        appliedProjection,
      );
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(0);
    });

    it('serializes concurrent compensation so only one rollback takes effect', async () => {
      await seedReferralProjection();
      replayableObjectIds(97);
      const artifact = await applySource();
      const first = await prepareRollback(artifact);
      const otherRun = 'p7-rival-rollback';
      const second = plan(
        'rollback',
        otherRun,
        await runtime.inspectRollback(artifact, otherRun),
      );
      const results = await Promise.allSettled([
        transact((session) => runtime.rollbackBatch(artifact, first, session)),
        transact((session) => runtime.rollbackBatch(artifact, second, session)),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        results.find((result) => result.status === 'rejected'),
      ).toMatchObject({
        reason: { message: 'Quest score rollback postimage drifted.' },
      });
      expect(await db().collection(ROLLBACKS).countDocuments()).toBe(1);
      expect(
        await db().collection(PROJECTIONS).findOne({ user_id: MEMBER }),
      ).toMatchObject({ score: 0 });
      await expectStableMoneyRows();
    });
  },
);
