import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { pgJoin, pgRaw, pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import { DefaultQuestFxRateProvider } from 'src/quest-task-engine/quest-fx-rate.provider';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { EffectSource } from 'src/test-support/recorded-response';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { QuestProvisionalScorePointRefresh } from './quest-provisional-score.point-refresh';
import {
  deriveQuestScoreTransition,
  stableScorePayloadHash,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import {
  questScoreTransitionEventKey,
  QuestProvisionalScoreService,
} from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import {
  clearQuestScorePgTables,
  hexOf,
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

/**
 * #6403 Part 6. What the provisional-score engine does on a real replica set
 * before its calls move behind the data-access layer: the point-gap cron
 * (`scheduledPointGapScan`), the worker drain that reaches `prepare` and
 * `applyPreparedInSession`, and the refresh the cron calls. Each step pins
 * its ObjectId counter, freezes the clock, and keeps the lease owner token
 * fixed, so a re-record writes the same bytes as the file.
 *
 * There is no HTTP route on these two files. The cron and the worker are the
 * entry points. A second member's rows are seeded beside the member under
 * test. Store-down steps throw a plain Error that carries a numeric code.
 * A replay matches the recorded call, answer, rows and commands. Upserted
 * row keys are sorted before they are stored, because the server's field
 * order for an upserted document is not stable.
 *
 * Each predicate of a money read has a row that fails it alone, stored before
 * the row the read wants, and rows that lack an optional field the read
 * filters on. A dropped or widened predicate then changes an answer, not only
 * the command log (#6905 round 2).
 *
 * Every stored score event has the full shape its writer gives it: apply's
 * natural and replay events, and the operator rollback's compensation. An
 * optional field that takes more than one real value (`event_kind`) has a
 * stored row of each value as well as a row without it (#6905 round 3).
 */

let ownerToken = '00000000-0000-4000-8000-000000000001';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => ownerToken,
  };
});

import path from 'node:path';
const RECORDINGS = 'quest-provisional-score-p6';
const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded',
  RECORDINGS,
);
const NOW = new Date('2026-11-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-06-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-12-01T00:00:00.000Z');
const GRACE = new Date('2026-12-15T00:00:00.000Z');
const CONVERTED = new Date('2026-07-10T04:00:00.000Z');
const OBSERVED = new Date('2026-07-15T04:00:00.000Z');
const POINT_CREATED = new Date('2026-11-10T05:00:00.000Z');
const POINT_UPDATED = new Date('2026-11-15T04:59:30.000Z');

const QUEST = new Types.ObjectId('64b1000000000000000000a1');
const MEMBER = new Types.ObjectId('64b1000000000000000000b1');
const DECOY = new Types.ObjectId('64b1000000000000000000b2');
const CONVERSION = new Types.ObjectId('64b1000000000000000000c1');
const DECOY_CONVERSION = new Types.ObjectId('64b1000000000000000000c2');
const POINT = new Types.ObjectId('64b1000000000000000000d1');
const DECOY_POINT = new Types.ObjectId('64b1000000000000000000d2');
const JOB = new Types.ObjectId('64b1000000000000000000e1');
const DECOY_STATE = new Types.ObjectId('64b1000000000000000000f1');
/** A quest that is not the one under test, for rows that differ in their quest alone. */
const OTHER_QUEST = new Types.ObjectId('64b1000000000000000000aa');
/** Round 2 (#6905 N2): a window that ended, a grace between it and now, and a point time inside that grace. */
const CLOSED_END = new Date('2026-11-12T00:00:00.000Z');
const CLOSED_GRACE = new Date('2026-11-14T00:00:00.000Z');
const LATE_ARRIVAL = new Date('2026-11-13T00:00:00.000Z');
/**
 * Round 3 (#6905 N6): when the stored score events were written, oldest
 * first: the apply, the operator rollback that compensated it, the replay.
 */
const APPLIED_AT = new Date('2026-11-15T02:00:00.000Z');
const ROLLED_BACK_AT = new Date('2026-11-15T03:00:00.000Z');
const REPLAYED_AT = new Date('2026-11-15T04:00:00.000Z');
/**
 * Round 4 (#6905 N7): a second operator run re-applied the transition as
 * the generation-1 replay, its rollback compensated that replay, and a third
 * run wrote the generation-2 replay.
 */
const ROLLED_BACK_AGAIN_AT = new Date('2026-11-15T04:20:00.000Z');
const REPLAYED_AGAIN_AT = new Date('2026-11-15T04:40:00.000Z');

/** What `prepare` returns for a job it will apply. */
type AppliedJob = Extract<
  Awaited<ReturnType<QuestProvisionalScoreService['prepare']>>,
  { outcome: 'apply' }
>;

const ROW_COLLECTIONS = [
  'quest_provisional_score_leases',
  'quest_user_score_projections',
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'points',
] as const;

function pinObjectIds(step: number): void {
  const bytes = Uint8Array.from([
    0x64,
    0x03,
    0x06,
    step & 0xff,
    (step >> 8) & 0xff,
  ]);
  for (const ctor of [Types.ObjectId] as unknown as Array<{
    index: number;
    PROCESS_UNIQUE: Uint8Array;
  }>) {
    ctor.PROCESS_UNIQUE = bytes;
    ctor.index = 0;
  }
}

/** Server-minted ids (an upsert that does not send `_id`) change every run. */
function rowsWithoutServerId(
  ctxRef: () => QuestScorePgContext,
  tableName: string,
): EffectSource {
  let inner: EffectSource | undefined;
  return {
    begin: () => {
      inner = pgRowChanges(ctxRef(), tableName, {
        omitVersion: tableName === 'quest_provisional_score_leases',
      });
      return inner.begin();
    },
    end: async () => {
      const changes = (await inner!.end()) as Array<{
        op: string;
        row: Record<string, unknown>;
      }>;
      return changes.map((change) => {
        const row = { ...change.row };
        delete row._id;
        if (
          tableName === 'quest_conversion_score_events' &&
          change.op === 'inserted'
        ) {
          const id = (row._id as { $oid?: string } | undefined)?.$oid;
          const extras = id ? seededEventExtras.get(id) : undefined;
          if (extras) Object.assign(row, extras);
        }
        return {
          op: change.op,
          row: sortKeys(row),
        };
      });
    },
  };
}

const seededEventExtras = new Map<string, Record<string, unknown>>();

function pgChangedRows(
  ctxRef: () => QuestScorePgContext,
  tableName: string,
): EffectSource {
  let inner: EffectSource | undefined;
  return {
    begin: () => {
      inner = pgRowChanges(ctxRef(), tableName, {
        omitVersion:
          tableName === 'quest_provisional_score_jobs' ||
          tableName === 'quest_provisional_score_leases',
      });
      return inner.begin();
    },
    end: async () => {
      const changes = (await inner!.end()) as Array<{
        op: string;
        row: Record<string, unknown>;
      }>;
      return changes.map((change) => {
        const row = { ...change.row };
        if (
          tableName === 'quest_conversion_score_states' &&
          change.op === 'inserted' &&
          (row._id as { $oid?: string } | undefined)?.$oid ===
            DECOY_STATE.toHexString() &&
          row.status === 'approved' &&
          row.classification === undefined
        ) {
          delete row.status;
        }
        if (
          tableName === 'quest_conversion_score_events' &&
          change.op === 'inserted'
        ) {
          const id = (row._id as { $oid?: string } | undefined)?.$oid;
          const extras = id ? seededEventExtras.get(id) : undefined;
          if (extras) Object.assign(row, extras);
        }
        return {
          op: change.op,
          row: sortKeys(row),
        };
      });
    },
  };
}

/** Upserted documents come back with an unstable key order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((inner) => sortKeys(inner));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortKeys(record[key])]),
  );
}

function scoring(
  state: 'shadow' | 'live' | 'frozen' = 'shadow',
  grace: Date = GRACE,
): Record<string, unknown> {
  return {
    policy: TRACKED_PENDING_POLICY,
    state,
    projection_version: 1,
    window_start_at: WINDOW_START,
    window_end_exclusive_at: WINDOW_END,
    arrival_grace_end_at: grace,
    economics_epoch: 1,
    ...(state === 'frozen' ? { frozen_at: GRACE } : {}),
  };
}

type PgShimModel = {
  createIndexes: () => Promise<void>;
  insertMany: (docs: Array<Record<string, unknown>>) => Promise<void>;
  create: (
    docOrDocs: Record<string, unknown> | Array<Record<string, unknown>>,
  ) => Promise<void>;
  collection: {
    insertOne: (doc: Record<string, unknown>) => Promise<void>;
    insertMany: (docs: Array<Record<string, unknown>>) => Promise<void>;
    findOne: (
      filter: Record<string, unknown>,
    ) => Promise<Record<string, unknown> | null>;
    updateOne: (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => Promise<void>;
    deleteOne: (filter: Record<string, unknown>) => Promise<void>;
    deleteMany: (filter: Record<string, unknown>) => Promise<void>;
  };
};

function makePgModel(
  ctxRef: () => QuestScorePgContext,
  tableName: string,
  insertFn: (
    ctx: QuestScorePgContext,
    row: Record<string, unknown>,
  ) => Promise<void>,
): PgShimModel {
  const insertOne = async (doc: Record<string, unknown>) => {
    const row = doc._id ? doc : { _id: new Types.ObjectId(), ...doc };
    await insertFn(ctxRef(), row);
    if (tableName === 'quest_conversion_score_events') {
      const id = hexOf(row._id);
      const extras: Record<string, unknown> = {};
      for (const k of [
        'compensates_event_key',
        'operation_run_id',
        'source_operation_run_id',
      ]) {
        if (row[k] !== undefined) extras[k] = row[k];
      }
      if (id && Object.keys(extras).length > 0) {
        seededEventExtras.set(id, extras);
      }
    }
  };
  const insertMany = async (docs: Array<Record<string, unknown>>) => {
    for (const d of docs) await insertOne(d);
  };
  const create = async (
    docOrDocs: Record<string, unknown> | Array<Record<string, unknown>>,
  ) => {
    if (Array.isArray(docOrDocs)) await insertMany(docOrDocs);
    else await insertOne(docOrDocs);
  };
  const findOne = async (filter: Record<string, unknown>) => {
    const ctx = ctxRef();
    if (tableName === 'conversions' && filter._id) {
      const tempEngine = new PostgresQuestProvisionalScoreEngineAdapter(
        ctx.pool,
        ctx.schema,
      );
      return (await tempEngine.findConversionById(filter._id)) as Record<
        string,
        unknown
      > | null;
    }
    const tbl = pgTable(tableName, ctx.schema);
    if (filter._id) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        pgSql`SELECT * FROM ${tbl} WHERE id = ${hexOf(filter._id)} LIMIT 1`,
      );
      return rows[0] ?? null;
    }
    if (typeof filter.lease_key === 'string') {
      const rows = await ctx.db.query<Record<string, unknown>>(
        pgSql`SELECT * FROM ${tbl} WHERE lease_key = ${filter.lease_key} LIMIT 1`,
      );
      return rows[0] ?? null;
    }
    return null;
  };
  const deleteOne = async (filter: Record<string, unknown>) => {
    const ctx = ctxRef();
    const tbl = pgTable(tableName, ctx.schema);
    if (filter._id) {
      await ctx.db.execute(
        pgSql`DELETE FROM ${tbl} WHERE id = ${hexOf(filter._id)}`,
      );
    }
  };
  const deleteMany = async (filter: Record<string, unknown>) => {
    const ctx = ctxRef();
    const tbl = pgTable(tableName, ctx.schema);
    if (filter._id) {
      await ctx.db.execute(
        pgSql`DELETE FROM ${tbl} WHERE id = ${hexOf(filter._id)}`,
      );
    } else if (typeof filter.lease_key === 'string') {
      await ctx.db.execute(
        pgSql`DELETE FROM ${tbl} WHERE lease_key = ${filter.lease_key}`,
      );
    } else if (Object.keys(filter).length === 0) {
      await ctx.db.execute(pgSql`DELETE FROM ${tbl}`);
    }
  };
  const updateOne = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => {
    const ctx = ctxRef();
    const tbl = pgTable(tableName, ctx.schema);
    const setObj = (update.$set as Record<string, unknown> | undefined) ?? {};
    const unsetObj =
      (update.$unset as Record<string, unknown> | undefined) ?? {};
    const fragments = [];
    for (const [k, v] of Object.entries(setObj)) {
      if (k === 'provisional_scoring') {
        const obj =
          v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
        const psCols: Array<[string, string]> = [
          ['policy', 'text'],
          ['state', 'text'],
          ['projection_version', 'int'],
          ['window_start_at', 'timestamptz'],
          ['window_end_exclusive_at', 'timestamptz'],
          ['arrival_grace_end_at', 'timestamptz'],
          ['frozen_at', 'timestamptz'],
          ['economics_epoch', 'int'],
        ];
        for (const [field, kind] of psCols) {
          const fv = obj?.[field];
          if (fv === undefined || fv === null) {
            fragments.push(
              pgSql`${pgRaw(`provisional_scoring_${field}`)} = NULL`,
            );
          } else if (kind === 'timestamptz') {
            fragments.push(
              fv instanceof Date && !Number.isNaN(fv.getTime())
                ? pgSql`${pgRaw(`provisional_scoring_${field}`)} = ${fv.toISOString()}::timestamptz`
                : pgSql`${pgRaw(`provisional_scoring_${field}`)} = NULL`,
            );
          } else if (kind === 'int') {
            fragments.push(
              typeof fv === 'number' && Number.isInteger(fv)
                ? pgSql`${pgRaw(`provisional_scoring_${field}`)} = ${fv}::int`
                : pgSql`${pgRaw(`provisional_scoring_${field}`)} = NULL`,
            );
          } else {
            fragments.push(
              typeof fv === 'string'
                ? pgSql`${pgRaw(`provisional_scoring_${field}`)} = ${fv}`
                : pgSql`${pgRaw(`provisional_scoring_${field}`)} = NULL`,
            );
          }
        }
        continue;
      }
      const col = k.startsWith('provisional_scoring.')
        ? k.replace('provisional_scoring.', 'provisional_scoring_')
        : k === 'updatedAt'
          ? 'updated_at'
          : k === 'createdAt'
            ? 'created_at'
            : k;
      if (v instanceof Date) {
        fragments.push(pgSql`${pgRaw(col)} = ${v.toISOString()}::timestamptz`);
      } else if (Array.isArray(v)) {
        fragments.push(pgSql`${pgRaw(col)} = ${v.map(String)}::text[]`);
      } else if (typeof v === 'number') {
        if (
          tableName === 'points' &&
          (col === 'point' || col === 'conversion_id')
        ) {
          fragments.push(pgSql`${pgRaw(col)} = ${v}::double precision`);
        } else {
          fragments.push(pgSql`${pgRaw(col)} = ${String(v)}::numeric`);
        }
      } else if (typeof v === 'boolean') {
        fragments.push(pgSql`${pgRaw(col)} = ${v}::boolean`);
      } else if (v === null) {
        fragments.push(pgSql`${pgRaw(col)} = NULL`);
      } else {
        if (tableName === 'conversions' && col === 'user_id') {
          const isHex = /^[0-9a-f]{24}$/i.test(String(v));
          fragments.push(
            pgSql`user_id_kind = ${isHex ? 'objectid' : 'string'}`,
          );
        }
        fragments.push(pgSql`${pgRaw(col)} = ${String(v)}`);
      }
    }
    const unsetKeys = Object.keys(unsetObj);
    if (unsetKeys.length > 0 && tableName === 'conversions') {
      fragments.push(
        pgSql`stored_absent_keys = array_cat(COALESCE(stored_absent_keys, '{}'), ${unsetKeys}::text[])`,
      );
      for (const k of unsetKeys) {
        if (
          k === 'provider_conversion_id' ||
          k === 'provider_account' ||
          k === 'source'
        ) {
          fragments.push(pgSql`${pgRaw(k)} = NULL`);
        }
      }
    } else {
      for (const k of unsetKeys) {
        const col =
          k === 'updatedAt'
            ? 'updated_at'
            : k === 'createdAt'
              ? 'created_at'
              : k;
        fragments.push(pgSql`${pgRaw(col)} = NULL`);
      }
    }
    if (fragments.length === 0 || !filter._id) return;
    await ctx.db.execute(
      pgSql`UPDATE ${tbl} SET ${pgJoin(fragments, ', ')} WHERE id = ${hexOf(filter._id)}`,
    );
  };
  return {
    createIndexes: async () => undefined,
    insertMany,
    create,
    collection: {
      insertOne,
      insertMany,
      findOne,
      updateOne,
      deleteOne,
      deleteMany,
    },
  };
}

function loggerLines(): EffectSource {
  let lines: string[][] = [];
  let spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines = [];
      for (const spy of spies) spy.mockRestore();
      spies = (['log', 'warn', 'error'] as const).map((method) =>
        jest
          .spyOn(Logger.prototype, method)
          .mockImplementation((...args: unknown[]) => {
            lines.push([method, ...args.map((part) => String(part))]);
          }),
      );
    },
    end() {
      const captured = lines;
      for (const spy of spies) spy.mockRestore();
      spies = [];
      lines = [];
      return captured;
    },
  };
}

function settled(
  run: () => Promise<unknown>,
): () => Promise<Record<string, unknown>> {
  return async () => {
    try {
      return { status: 'resolved', value: await run() };
    } catch (error) {
      const row = error as { name?: string; message?: string; code?: unknown };
      return {
        status: 'rejected',
        name: row.name ?? 'Error',
        code: typeof row.code === 'number' ? row.code : null,
        message: String(row.message ?? ''),
      };
    }
  };
}

const suite = postgresTestSkipReason() ? describe.skip : describe;

suite(
  'provisional-score engine PG19 recorded parity suite (#6403 Part 6)',
  () => {
    jest.setTimeout(180_000);
    let ctx: QuestScorePgContext;
    let engine: PostgresQuestProvisionalScoreEngineAdapter;
    let queue: PostgresQuestProvisionalScoreQueueAdapter;
    let quests: PgShimModel;
    let conversions: PgShimModel;
    let points: PgShimModel;
    let offers: PgShimModel;
    let users: PgShimModel;
    let events: PgShimModel;
    let states: PgShimModel;
    let projections: PgShimModel;
    let leases: PgShimModel;
    let jobs: PgShimModel;
    let service: QuestProvisionalScoreService;
    let scanner: QuestProvisionalScorePointRefresh;
    let worker: QuestProvisionalScoreWorker;
    let coordinator: QuestProvisionalScoreCoordinator;
    let beat: (() => void) | undefined;
    const saved: Record<string, string | undefined> = {};
    const replayedNames = new Set<string>();
    const refuseConstraints: Array<{ table: string; constraint: string }> = [];

    const ctxRef = () => ctx;
    const effects: Record<string, EffectSource> = {
      warnings: loggerLines(),
      ...Object.fromEntries(
        ROW_COLLECTIONS.map((name) => [
          `rows:${name}`,
          name === 'quest_provisional_score_leases' ||
          name === 'quest_user_score_projections'
            ? rowsWithoutServerId(ctxRef, name)
            : pgChangedRows(ctxRef, name),
        ]),
      ),
    };

    beforeAll(async () => {
      for (const name of [
        'QUEST_PROVISIONAL_SCORE_MODE',
        'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
        'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
      ]) {
        saved[name] = process.env[name];
      }
      ctx = await startQuestScorePg('qpsp6');
      const ctxGetter = () => ctx;
      quests = makePgModel(ctxGetter, 'quests', insertQuestRow);
      conversions = makePgModel(ctxGetter, 'conversions', insertConversionRow);
      points = makePgModel(ctxGetter, 'points', insertPointRow);
      offers = makePgModel(ctxGetter, 'offers', insertOfferRow);
      users = makePgModel(ctxGetter, 'users', insertUserRow);
      events = makePgModel(
        ctxGetter,
        'quest_conversion_score_events',
        insertEventRow,
      );
      states = makePgModel(
        ctxGetter,
        'quest_conversion_score_states',
        insertStateRow,
      );
      projections = makePgModel(
        ctxGetter,
        'quest_user_score_projections',
        insertProjectionRow,
      );
      leases = makePgModel(
        ctxGetter,
        'quest_provisional_score_leases',
        insertLeaseRow,
      );
      jobs = makePgModel(
        ctxGetter,
        'quest_provisional_score_jobs',
        insertJobRow,
      );

      engine = new PostgresQuestProvisionalScoreEngineAdapter(
        ctx.pool,
        ctx.schema,
      );
      queue = new PostgresQuestProvisionalScoreQueueAdapter(ctx.pool, {
        schema: ctx.schema,
      });
      const userRead = new PostgresUserReadAdapter(ctx.pool, ctx.schema);
      coordinator = new QuestProvisionalScoreCoordinator(queue);
      service = new QuestProvisionalScoreService(
        engine,
        ctx.tx,
        new DefaultQuestFxRateProvider(),
        coordinator,
        userRead,
      );
      scanner = new QuestProvisionalScorePointRefresh(engine, service);
      worker = new QuestProvisionalScoreWorker(
        queue,
        ctx.tx,
        service,
        coordinator,
      );
    });

    afterAll(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await ctx?.close();
      const expected = listRecordedStepNames(RECORDINGS_DIR);
      expect([...replayedNames].sort()).toEqual(expected);
    });

    beforeEach(async () => {
      seededEventExtras.clear();
      pinObjectIds(0);
      ownerToken = '00000000-0000-4000-8000-000000000001';
      beat = undefined;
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
      jest.spyOn(global, 'setInterval').mockImplementation((handler) => {
        beat = handler as () => void;
        return 1 as unknown as ReturnType<typeof setInterval>;
      });
      jest.spyOn(global, 'clearInterval').mockImplementation(() => undefined);
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = QUEST.toHexString();
      while (refuseConstraints.length > 0) {
        const entry = refuseConstraints.pop()!;
        const tbl = pgTable(entry.table, ctx.schema);
        const cname = pgTable(entry.constraint, undefined);
        await ctx.db.execute(
          pgSql`ALTER TABLE ${tbl} DROP CONSTRAINT IF EXISTS ${cname}`,
        );
      }
      await clearQuestScorePgTables(ctx);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    async function step(
      name: string,
      _call: Record<string, unknown>,
      run: () => Promise<unknown>,
      stepNo: number,
      env?: Record<string, string | null>,
      options: { ignoreErrorMessage?: boolean } = {},
    ): Promise<void> {
      replayedNames.add(name);
      jest.setSystemTime(NOW);
      pinObjectIds(stepNo);
      ownerToken = `00000000-0000-4000-8000-${String(stepNo).padStart(12, '0')}`;
      const before = Object.keys(env ?? {}).map(
        (key) => [key, process.env[key]] as const,
      );
      if (env) {
        for (const [key, value] of Object.entries(env)) {
          if (value === null) delete process.env[key];
          else process.env[key] = value;
        }
      }
      try {
        for (const source of Object.values(effects)) await source.begin();
        const output = await settled(run)();
        const live: Record<string, unknown> = {};
        for (const [key, source] of Object.entries(effects)) {
          live[key] = await source.end();
        }
        const recorded = readRecordedStep(RECORDINGS_DIR, name);
        const { commands: _commands, ...recordedEffects } = recorded.effects;
        const normalizedOutput = JSON.parse(JSON.stringify(output));
        if (options.ignoreErrorMessage) {
          expect(normalizedOutput.status).toBe(
            (recorded.output as { status: string }).status,
          );
          expect(JSON.parse(JSON.stringify(live))).toStrictEqual(
            recordedEffects,
          );
        } else {
          expect({
            output: normalizedOutput,
            effects: JSON.parse(JSON.stringify(live)),
          }).toStrictEqual({
            output: recorded.output,
            effects: recordedEffects,
          });
        }
      } finally {
        for (const [key, value] of before) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    /** One row that fails exactly one predicate of the point-gap scan.
     *  They belong to a third member, so a rebuild of the member under test
     *  does not count them, and a filter that drops a predicate writes a
     *  projection for this member instead.
     */
    async function seedUnmatchedScanRows(): Promise<void> {
      const outsider = new Types.ObjectId('64b1000000000000000000b3');
      const beforeWindow = new Date(NOW.getTime() - 3 * 60_000);
      const afterNow = new Date(NOW.getTime() + 60_000);
      const rows = [
        ['d5', 'remove', 'referral', POINT_UPDATED, undefined],
        [
          'd6',
          'remove',
          'reward_quest_social:follow',
          POINT_UPDATED,
          undefined,
        ],
        ['d7', 'add', 'quest_task_v2', POINT_UPDATED, 'quest:task:1:buyer:'],
        ['d8', 'hold', 'quest_task_v2', POINT_UPDATED, 'x:referrer:y'],
        ['d9', 'add', 'referral', beforeWindow, undefined],
        ['da', 'add', 'referral', afterNow, undefined],
        ['db', 'add', 'purchase', POINT_UPDATED, undefined],
      ] as const;
      await points.collection.insertMany(
        rows.map(([suffix, type, action, updatedAt, key]) => ({
          _id: new Types.ObjectId(`64b1000000000000000000${suffix}`),
          user_id: outsider,
          point: 1,
          type,
          action,
          createdAt: POINT_CREATED,
          updatedAt,
          ...(key ? { idempotency_key: key } : {}),
        })),
      );
      // Round 2: a referrer-shaped key on an action that is not quest_task_v2,
      // a social action that holds the prefix but does not start with it, a
      // quest-task row with no idempotency_key, and a referral with no
      // updatedAt. The last two are the missing-field rows of the scan.
      await points.collection.insertMany([
        {
          _id: new Types.ObjectId('64b1000000000000000000dc'),
          user_id: outsider,
          point: 1,
          type: 'add',
          action: 'reward_other',
          createdAt: POINT_CREATED,
          updatedAt: POINT_UPDATED,
          idempotency_key: 'x:referrer:z',
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000dd'),
          user_id: outsider,
          point: 1,
          type: 'add',
          action: 'legacy_reward_quest_social:follow',
          createdAt: POINT_CREATED,
          updatedAt: POINT_UPDATED,
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000de'),
          user_id: outsider,
          point: 1,
          type: 'add',
          action: 'quest_task_v2',
          createdAt: POINT_CREATED,
          updatedAt: POINT_UPDATED,
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000df'),
          user_id: outsider,
          point: 1,
          type: 'add',
          action: 'referral',
          createdAt: POINT_CREATED,
        },
      ]);
    }

    async function seedUsers(): Promise<void> {
      await users.collection.insertMany([
        { _id: MEMBER, email: 'member@example.com' },
        { _id: DECOY, email: 'decoy@example.com' },
      ]);
    }

    async function seedQuest(
      state: 'shadow' | 'live' | 'frozen' = 'shadow',
      grace: Date = GRACE,
    ): Promise<void> {
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: scoring(state, grace),
      });
    }

    function conversionDoc(
      id: Types.ObjectId,
      userId: Types.ObjectId,
    ): Record<string, unknown> {
      return {
        _id: id,
        conversion_id: id.equals(CONVERSION) ? 640301 : 640302,
        source: 'involve',
        provider_account: 'default',
        user_id: userId,
        conversion_status: 'pending',
        datetime_conversion: CONVERTED,
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        merchant_id: 9,
        flagged: false,
        flag_reason: '',
        quest_synthetic_reward: false,
      };
    }

    /** `decoyFirst` stores the other member's conversion first, so a read that drops `_id` returns it. */
    async function seedConversion(decoyFirst = false): Promise<string> {
      const doc = conversionDoc(CONVERSION, MEMBER);
      const decoy = conversionDoc(DECOY_CONVERSION, DECOY);
      for (const row of decoyFirst ? [decoy, doc] : [doc, decoy]) {
        await conversions.collection.insertOne(row);
      }
      return coordinator.sourcePayloadHash(doc);
    }

    function projectionRow(
      id: string,
      questId: Types.ObjectId,
      userId: Types.ObjectId,
      projectionVersion: number,
      score: number,
    ): Record<string, unknown> {
      return {
        _id: new Types.ObjectId(id),
        quest_id: questId,
        user_id: userId,
        projection_version: projectionVersion,
        conversion_points: score,
        merchant_bonus_points: 0,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score,
        active_merchant_ids: [],
        source_high_water: 'seed',
        point_source_high_water: 'seed',
        projected_at: new Date('2026-01-01T00:00:00.000Z'),
      };
    }

    function referralPoint(): Record<string, unknown> {
      return {
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      };
    }

    async function seedPoint(row: Record<string, unknown>): Promise<void> {
      await points.collection.insertOne(row);
    }

    async function seedJob(
      hash: string,
      extra: Record<string, unknown> = {},
    ): Promise<void> {
      await jobs.collection.insertOne({
        _id: JOB,
        job_key: 'job-p6-1',
        quest_id: QUEST,
        conversion_id: CONVERSION,
        source_payload_hash: hash,
        observed_at: OBSERVED,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        ...extra,
      });
    }

    /**
     * A score event in the full shape apply writes (`service.ts:590-622`):
     * every field the schema requires, the timestamps and `__v`, and for a
     * replay `event_kind` and `replay_generation` (`:613-618`). A stored event
     * that lacks a field drops out of every predicate on that field, so it
     * pins nothing (#6905 N6).
     */
    function appliedEvent(
      id: string,
      prepared: AppliedJob,
      transition: ReturnType<typeof deriveQuestScoreTransition>,
      at: Date,
      replayGeneration = 0,
    ): Record<string, unknown> {
      return {
        _id: new Types.ObjectId(id),
        event_key: questScoreTransitionEventKey(
          {
            quest_id: String(prepared.quest_id),
            conversion_id: String(prepared.conversion_id),
            source_payload_hash: prepared.source_payload_hash,
            epoch: transition.epoch,
            delta: transition.delta,
          },
          replayGeneration,
        ),
        quest_id: prepared.quest_id,
        conversion_id: prepared.conversion_id,
        canonical_provider_identity: prepared.canonical_provider_identity,
        user_id: prepared.user_id,
        status: prepared.status,
        classification: prepared.classification,
        reason: prepared.reason,
        frozen_score: transition.next_frozen_score,
        delta: transition.delta,
        epoch: transition.epoch,
        fx_currency: prepared.fx.currency,
        fx_rate_to_thb: prepared.fx.rate,
        fx_source: prepared.fx.source,
        fx_as_of: prepared.fx.as_of,
        source_payload_hash: prepared.source_payload_hash,
        score_input_hash: prepared.score_input_hash,
        score_conversion_at: prepared.score_conversion_at,
        observed_at: prepared.observed_at,
        projection_version: prepared.projection_version,
        ...(replayGeneration > 0
          ? {
              event_kind: 'score_transition_replay',
              replay_generation: replayGeneration,
            }
          : {}),
        createdAt: at,
        updatedAt: at,
        __v: 0,
      };
    }

    /**
     * The compensation an operator rollback writes for `source`
     * (`quest-provisional-score.operator-runtime.ts:2374-2411`): the source
     * event without `_id`, the timestamps and `__v`, then the restored
     * state's values (the defaults when no state came before), the delta
     * reversed, `event_kind: 'operator_compensation'` and the run ids. The
     * runtime inserts it through the driver, so it has no `__v`. `run` names
     * the operator run whose rollback wrote it, and `at` is when.
     */
    function compensationEvent(
      id: string,
      eventKey: string,
      source: Record<string, unknown>,
      restored: Record<string, unknown> | null,
      { run, at }: { run: number; at: Date } = { run: 1, at: ROLLED_BACK_AT },
    ): Record<string, unknown> {
      return {
        _id: new Types.ObjectId(id),
        ...Object.fromEntries(
          Object.entries(source).filter(
            ([key]) => !['_id', 'createdAt', 'updatedAt', '__v'].includes(key),
          ),
        ),
        event_key: eventKey,
        status: String(restored?.status ?? 'rolled_back'),
        classification: String(restored?.classification ?? 'operator_rollback'),
        reason: `operator_compensation:p6-run-${run}`,
        frozen_score: Number(restored?.frozen_score ?? 0),
        delta: -Number(source.delta ?? 0),
        epoch: Number(restored?.epoch ?? source.epoch ?? 0),
        fx_currency: String(restored?.fx_currency ?? source.fx_currency),
        fx_rate_to_thb: Number(
          restored?.fx_rate_to_thb ?? source.fx_rate_to_thb ?? 0,
        ),
        fx_source: String(restored?.fx_source ?? source.fx_source),
        fx_as_of: restored?.fx_as_of ?? source.fx_as_of,
        source_payload_hash: String(source.source_payload_hash),
        observed_at: at,
        event_kind: 'operator_compensation',
        operation_run_id: `p6-rollback-${run}`,
        source_operation_run_id: `p6-run-${run}`,
        compensates_event_key: source.event_key,
        createdAt: at,
        updatedAt: at,
      };
    }

    it('01 scan does nothing when the mode is off', async () => {
      await step(
        '01-scan-mode-off',
        { entry: 'scheduledPointGapScan', mode: 'off' },
        () => scanner.scheduledPointGapScan(),
        1,
        { QUEST_PROVISIONAL_SCORE_MODE: 'off' },
      );
    });

    it('02 scan does nothing when the consumer is off', async () => {
      await step(
        '02-scan-consumer-off',
        { entry: 'scheduledPointGapScan', consumer: false },
        () => scanner.scheduledPointGapScan(),
        2,
        { QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'false' },
      );
    });

    it('03 a live empty scan inserts the lease and releases it', async () => {
      await step(
        '03-scan-live-empty',
        { entry: 'scheduledPointGapScan', mode: 'live', points: 0 },
        () => scanner.scheduledPointGapScan(),
        3,
        { QUEST_PROVISIONAL_SCORE_MODE: 'live' },
      );
    });

    it('04 a lease another owner still holds is not taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000091'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'someone-else',
        expires_at: new Date(NOW.getTime() + 60_000),
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '04-scan-lease-held',
        { entry: 'scheduledPointGapScan', lease: 'held' },
        () => scanner.scheduledPointGapScan(),
        4,
      );
    });

    it('05 an expired lease is taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000092'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
        expires_at: new Date(NOW.getTime() - 1000),
      });
      await step(
        '05-scan-lease-expired',
        { entry: 'scheduledPointGapScan', lease: 'expired' },
        () => scanner.scheduledPointGapScan(),
        5,
      );
    });

    it('06 a lease with no expiry is taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000093'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
      });
      await step(
        '06-scan-lease-missing-expiry',
        { entry: 'scheduledPointGapScan', lease: 'no-expiry' },
        () => scanner.scheduledPointGapScan(),
        6,
      );
    });

    it('07 a duplicate lease key returns without throwing', async () => {
      jest.spyOn(engine, 'acquirePointGapLease').mockResolvedValueOnce(null);
      await step(
        '07-scan-lease-duplicate-key',
        { entry: 'scheduledPointGapScan', lease: 'duplicate' },
        () => scanner.scheduledPointGapScan(),
        7,
      );
    });

    it('08 a referral point rebuilds each member from its own rows', async () => {
      await seedUsers();
      await seedQuest();
      await seedUnmatchedScanRows();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      // Higher _id, earlier updatedAt: time order and id order disagree.
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 99,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: new Date(POINT_UPDATED.getTime() - 1000),
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d3'),
        user_id: MEMBER,
        point: 50,
        type: 'add',
        action: 'purchase',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d4'),
        user_id: MEMBER,
        point: 7,
        type: 'remove',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '08-scan-member-points',
        { entry: 'scheduledPointGapScan', branch: 'referral' },
        () => scanner.scheduledPointGapScan(),
        8,
      );
    });

    it('09 a social point is the only row the social branch keeps', async () => {
      await seedUsers();
      await seedQuest();
      await seedUnmatchedScanRows();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 5,
        type: 'add',
        action: 'reward_quest_social:follow',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 5,
        type: 'add',
        action: 'reward_other',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '09-scan-social-branch',
        { entry: 'scheduledPointGapScan', branch: 'social' },
        () => scanner.scheduledPointGapScan(),
        9,
      );
    });

    it('10 a quest-task referrer row is the only task branch match', async () => {
      await seedUsers();
      await seedQuest();
      await seedUnmatchedScanRows();
      const key = `quest:${QUEST.toHexString()}:task:t1:referrer:${DECOY.toHexString()}`;
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: key,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: 'quest:other:task:t1:buyer:x',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '10-scan-task-branch',
        { entry: 'scheduledPointGapScan', branch: 'quest-task-referrer' },
        () => scanner.scheduledPointGapScan(),
        10,
      );
    });

    it('11 the cursor id branch keeps only the later id', async () => {
      await seedUsers();
      await seedQuest();
      await seedUnmatchedScanRows();
      const earlier = new Types.ObjectId('64b1000000000000000000d0');
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000094'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
        expires_at: new Date(NOW.getTime() - 1000),
        last_completed_at: POINT_UPDATED,
        last_completed_id: earlier,
      });
      await seedPoint({
        _id: earlier,
        user_id: DECOY,
        point: 3,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '11-scan-cursor-id-branch',
        { entry: 'scheduledPointGapScan', cursor: 'same-time-later-id' },
        () => scanner.scheduledPointGapScan(),
        11,
      );
    });

    it('12 a second scan changes the projection the first scan wrote', async () => {
      await seedUsers();
      await seedQuest();
      await projections.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000f9'),
        quest_id: QUEST,
        user_id: MEMBER,
        projection_version: 1,
        conversion_points: 0,
        merchant_bonus_points: 0,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 1,
        active_merchant_ids: [],
        source_high_water: 'seed',
        point_source_high_water: 'seed',
        projected_at: new Date('2026-01-01T00:00:00.000Z'),
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '12-scan-second-pass-upserts',
        { entry: 'scheduledPointGapScan', passes: 2 },
        async () => {
          await scanner.scheduledPointGapScan();
          await points.collection.updateOne(
            { _id: POINT },
            { $set: { point: 30 } },
          );
          await scanner.scheduledPointGapScan();
        },
        12,
      );
    });

    it('13 the lease is renewed while a refresh is still running', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      let release: (value: number) => void = () => undefined;
      const hung = new Promise<number>((resolve) => {
        release = resolve;
      });
      const refresh = jest
        .spyOn(service, 'refreshPointDerivedProjection')
        .mockReturnValue(hung);
      await step(
        '13-scan-lease-renew',
        { entry: 'scheduledPointGapScan', lease: 'renew' },
        async () => {
          const scan = scanner.scheduledPointGapScan();
          for (let i = 0; i < 500 && refresh.mock.calls.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (refresh.mock.calls.length === 0 || !beat) {
            throw new Error('the lease heartbeat was never scheduled');
          }
          jest.setSystemTime(new Date(NOW.getTime() + 5_000));
          beat();
          await new Promise((resolve) => setTimeout(resolve, 50));
          const renewed = await leases.collection.findOne({
            lease_key: 'quest-provisional-score:point-gap-scan:v1',
          });
          release(0);
          await scan;
          return {
            renewed_expires_at: renewed?.expires_at ?? null,
          };
        },
        13,
      );
    });

    it('14 a refused projection write leaves no projection and stamps the lease', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      jest
        .spyOn(engine, 'upsertProjection')
        .mockRejectedValueOnce(
          Object.assign(new Error('Document failed validation'), { code: 121 }),
        );
      await step(
        '14-scan-projection-write-refused',
        { entry: 'scheduledPointGapScan', store: 'projection-refused' },
        () => scanner.scheduledPointGapScan(),
        14,
        undefined,
        { ignoreErrorMessage: true },
      );
    });

    it('15 a bad point id refreshes nothing', async () => {
      await step(
        '15-refresh-bad-id',
        { entry: 'refreshPointDerivedProjection', pointId: 'not-an-id' },
        () => service.refreshPointDerivedProjection('not-an-id', NOW),
        15,
      );
    });

    it('16 a missing point refreshes nothing', async () => {
      await step(
        '16-refresh-missing-point',
        {
          entry: 'refreshPointDerivedProjection',
          pointId: POINT.toHexString(),
        },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        16,
      );
    });

    it('17 an empty quest allow-list refreshes nothing', async () => {
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '17-refresh-allowlist-empty',
        { entry: 'refreshPointDerivedProjection', allowlist: [] },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        17,
        { QUEST_PROVISIONAL_SCORE_QUEST_IDS: '' },
      );
    });

    it('18 a frozen quest and a closed grace are not refreshed', async () => {
      await seedUsers();
      await quests.collection.insertMany([
        {
          _id: QUEST,
          provisional_scoring: scoring('frozen'),
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000a2'),
          provisional_scoring: {
            ...scoring('shadow', new Date('2026-11-01T00:00:00.000Z')),
            window_end_exclusive_at: new Date('2026-10-01T00:00:00.000Z'),
          },
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '18-refresh-frozen-and-closed',
        { entry: 'refreshPointDerivedProjection', quests: 'frozen-and-closed' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        18,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: [
            QUEST.toHexString(),
            '64b1000000000000000000a2',
          ].join(','),
        },
      );
    });

    it('19 prepare throws when the mode is off', async () => {
      await step(
        '19-prepare-mode-off',
        { entry: 'prepare', mode: 'off' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: 'abc',
            source_authoritative: false,
          } as never),
        19,
        { QUEST_PROVISIONAL_SCORE_MODE: 'off' },
      );
    });

    it('20 prepare throws when the quest is missing', async () => {
      const hash = await seedConversion();
      await step(
        '20-prepare-missing-quest',
        { entry: 'prepare', quest: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        20,
      );
    });

    it('21 prepare throws when the conversion is missing', async () => {
      await seedQuest();
      await step(
        '21-prepare-missing-conversion',
        { entry: 'prepare', conversion: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: 'abc',
            source_authoritative: false,
          } as never),
        21,
      );
    });

    it('22 prepare closes after the grace', async () => {
      const grace = new Date('2026-07-10T00:00:00.000Z');
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: {
          ...scoring('shadow', grace),
          window_end_exclusive_at: new Date('2026-07-01T00:00:00.000Z'),
        },
      });
      const hash = await seedConversion();
      await step(
        '22-prepare-grace-closed',
        { entry: 'prepare', gate: 'grace' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        22,
      );
    });

    it('23 prepare returns frozen for a frozen quest', async () => {
      await seedQuest('frozen');
      const hash = await seedConversion();
      await step(
        '23-prepare-frozen',
        { entry: 'prepare', gate: 'frozen' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        23,
      );
    });

    it('24 prepare returns duplicate when the snapshot is already stored', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: hash,
        score_active: true,
        frozen_score: 100,
        canonical_provider_identity: 'involve:default:conv',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
      });
      await step(
        '24-prepare-duplicate',
        { entry: 'prepare', snapshot: 'duplicate' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        24,
      );
    });

    it('25 prepare returns stale for an older transition', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'f'.repeat(64),
        source_transition_version: 4,
        score_active: true,
        frozen_score: 100,
        canonical_provider_identity: 'involve:default:conv',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
      });
      await step(
        '25-prepare-stale',
        { entry: 'prepare', snapshot: 'stale' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: true,
            source_transition_version: 2,
          } as never),
        25,
      );
    });

    it('26 prepare throws when the member does not exist', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '26-prepare-missing-user',
        { entry: 'prepare', user: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        26,
      );
    });

    it('27 prepare scores a legacy purchase point instead of a quote', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      // Stored before the scored point, each failing one predicate of the
      // legacy read alone: the same purchase as a `remove`, and a purchase
      // with no conversion_id (Point.conversion_id is optional). A read that
      // drops `type: 'add'`, or keeps a missing conversion_id, finds two rows
      // and quarantines the job instead of scoring 40.
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d8'),
        user_id: MEMBER,
        point: 41,
        type: 'remove',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d9'),
        user_id: MEMBER,
        point: 42,
        type: 'add',
        action: 'purchase',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d7'),
        user_id: MEMBER,
        point: 1,
        type: 'add',
        action: 'signup',
        conversion_id: stored?.conversion_id,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 80,
        type: 'add',
        action: 'purchase',
        conversion_id: 640399,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '27-prepare-legacy-point',
        { entry: 'prepare', score: 'legacy-purchase' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        27,
      );
    });

    it('28 two legacy purchase points quarantine the job', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 41,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      // limit is 2, so a third match must not change the quarantine, and a
      // row that fails one predicate must not be one of the two read.
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d3'),
        user_id: MEMBER,
        point: 42,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d4'),
        user_id: DECOY,
        point: 1,
        type: 'add',
        action: 'purchase',
        conversion_id: 640399,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d5'),
        user_id: MEMBER,
        point: 1,
        type: 'remove',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d6'),
        user_id: MEMBER,
        point: 1,
        type: 'add',
        action: 'signup',
        conversion_id: stored?.conversion_id,
      });
      await seedJob(hash);
      await step(
        '28-drain-ambiguous-legacy',
        { entry: 'scheduledDrain', case: 'ambiguous-legacy' },
        () => worker.scheduledDrain(),
        28,
      );
    });

    it('29 a store failure while preparing leaves the job retryable', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      jest.spyOn(engine, 'findQuestById').mockImplementation(() => {
        throw Object.assign(new Error('mongo down'), { code: 91 });
      });
      await step(
        '29-drain-prepare-store-down',
        { entry: 'scheduledDrain', store: 'down' },
        () => worker.scheduledDrain(),
        29,
      );
    });

    it('30 the worker applies one score and leaves the other member alone', async () => {
      await seedUsers();
      // Stored first, so a read that drops `_id` finds it: a quest with no
      // provisional scoring, and (decoyFirst) the other member's conversion.
      await quests.collection.insertOne({ _id: OTHER_QUEST });
      await seedQuest();
      const hash = await seedConversion(true);
      await seedJob(hash);
      // The same conversion's state on another quest and on version 2, with
      // the same payload hash. Prepare and apply read the state by quest,
      // conversion and version, and the rebuild sums the member's active
      // states by quest and version, so each predicate keeps one of these out.
      await states.collection.insertMany([
        {
          _id: new Types.ObjectId('64b1000000000000000000f3'),
          quest_id: OTHER_QUEST,
          conversion_id: CONVERSION,
          user_id: MEMBER,
          projection_version: 1,
          source_payload_hash: hash,
          score_active: true,
          frozen_score: 7,
          merchant_id: 9,
          epoch: 1,
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000f4'),
          quest_id: QUEST,
          conversion_id: CONVERSION,
          user_id: MEMBER,
          projection_version: 2,
          source_payload_hash: hash,
          score_active: true,
          frozen_score: 11,
          merchant_id: 9,
          epoch: 1,
        },
      ]);
      // Another conversion's event, in the full shape apply writes: the
      // natural-event read names its key.
      await events.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000e4'),
        event_key: '1'.repeat(64),
        quest_id: QUEST,
        conversion_id: DECOY_CONVERSION,
        canonical_provider_identity: 'involve:default:decoy',
        user_id: DECOY,
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        frozen_score: 999,
        delta: 999,
        epoch: 1,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        source_payload_hash: 'e'.repeat(64),
        score_input_hash: 'f'.repeat(64),
        score_conversion_at: CONVERTED,
        observed_at: OBSERVED,
        projection_version: 1,
        createdAt: APPLIED_AT,
        updatedAt: APPLIED_AT,
        __v: 0,
      });
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: DECOY_CONVERSION,
        user_id: DECOY,
        projection_version: 1,
        source_payload_hash: 'e'.repeat(64),
        score_active: true,
        frozen_score: 999,
        merchant_id: 9,
        canonical_provider_identity: 'involve:default:decoy',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        epoch: 1,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 70,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '30-drain-applies',
        { entry: 'scheduledDrain', case: 'apply' },
        () => worker.scheduledDrain(),
        30,
      );
    });

    it('31 a missing quest quarantines the job', async () => {
      const hash = await seedConversion();
      await seedJob(hash);
      await step(
        '31-drain-missing-quest',
        { entry: 'scheduledDrain', case: 'missing-quest' },
        () => worker.scheduledDrain(),
        31,
      );
    });

    it('32 the worker does nothing when the mode is off', async () => {
      await step(
        '32-drain-mode-off',
        { entry: 'scheduledDrain', mode: 'off' },
        () => worker.scheduledDrain(),
        32,
        { QUEST_PROVISIONAL_SCORE_MODE: 'off' },
      );
    });

    it('33 the unique indexes these writes rely on', async () => {
      await step(
        '33-write-indexes',
        { entry: 'createIndexes' },
        async () => {
          await leases.createIndexes();
          await projections.createIndexes();
          await events.createIndexes();
          await states.createIndexes();
          await jobs.createIndexes();
          return { indexed: true };
        },
        33,
      );
    });

    it('34 a non-duplicate store error is rethrown', async () => {
      jest
        .spyOn(engine, 'acquirePointGapLease')
        .mockRejectedValue(
          Object.assign(new Error('mongo down'), { code: 91 }),
        );
      await step(
        '34-scan-store-down',
        { entry: 'scheduledPointGapScan', store: 'down' },
        () => scanner.scheduledPointGapScan(),
        34,
      );
    });

    it('35 a lost lease heartbeat stops the scan', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      let release: (value: number) => void = () => undefined;
      const hung = new Promise<number>((resolve) => {
        release = resolve;
      });
      const refresh = jest
        .spyOn(service, 'refreshPointDerivedProjection')
        .mockReturnValue(hung);
      await step(
        '35-scan-lease-lost',
        { entry: 'scheduledPointGapScan', lease: 'lost' },
        async () => {
          const scan = scanner.scheduledPointGapScan();
          for (let i = 0; i < 500 && refresh.mock.calls.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (refresh.mock.calls.length === 0 || !beat) {
            throw new Error('the lease heartbeat was never scheduled');
          }
          await leases.collection.deleteMany({});
          beat();
          await new Promise((resolve) => setTimeout(resolve, 50));
          release(0);
          await scan;
        },
        35,
      );
    });

    it('36 a full page keeps the cursor instead of the overlap', async () => {
      // The quest window does not contain these points, so a refresh finds
      // nothing to write. The scan still has to choose which 500 of 501.
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: scoring('shadow', GRACE),
      });
      await quests.collection.updateOne(
        { _id: QUEST },
        {
          $set: {
            'provisional_scoring.window_start_at': new Date(
              '2020-01-01T00:00:00.000Z',
            ),
            'provisional_scoring.window_end_exclusive_at': new Date(
              '2020-02-01T00:00:00.000Z',
            ),
          },
        },
      );
      const memberId = new Types.ObjectId('64b1000000000000000000b9');
      const early = new Date(POINT_UPDATED.getTime() - 10_000);
      const rows = Array.from({ length: 500 }, (_unused, index) => ({
        _id: new Types.ObjectId(
          `64b16403${(index + 1).toString(16).padStart(16, '0')}`,
        ),
        user_id: memberId,
        point: 1,
        type: 'add' as const,
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: early,
      }));
      // Smallest _id, latest time: time order and id order disagree, and
      // the limit leaves this 501st row unscanned.
      rows.push({
        _id: new Types.ObjectId('64b164030000000000000000'),
        user_id: memberId,
        point: 1,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await points.collection.insertMany(rows);
      await seedUnmatchedScanRows();
      await step(
        '36-scan-full-page',
        { entry: 'scheduledPointGapScan', page: 'full', seeded: 501 },
        () => scanner.scheduledPointGapScan(),
        36,
      );
    });

    function job(hash: string, extra: Record<string, unknown> = {}) {
      return {
        quest_id: QUEST,
        conversion_id: CONVERSION,
        observed_at: OBSERVED,
        source_payload_hash: hash,
        source_authoritative: false,
        ...extra,
      } as never;
    }

    it('37 prepare returns superseded when the payload hash moved', async () => {
      await seedQuest();
      await seedConversion();
      await step(
        '37-prepare-superseded',
        { entry: 'prepare', gate: 'superseded' },
        () => service.prepare(job('0'.repeat(64))),
        37,
      );
    });

    it('38 prepare quarantines a version conflict', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 2,
      });
      await step(
        '38-prepare-version-conflict',
        { entry: 'prepare', gate: 'version-conflict' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        38,
      );
    });

    it('39 prepare quarantines an unordered snapshot', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
      });
      await step(
        '39-prepare-order-ambiguous',
        { entry: 'prepare', gate: 'order-ambiguous' },
        () => service.prepare(job(hash)),
        39,
      );
    });

    it('40 prepare quarantines a quest outside the policy allow-list', async () => {
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: { ...scoring(), policy: 'other' },
      });
      const hash = await seedConversion();
      await step(
        '40-prepare-not-allowlisted',
        { entry: 'prepare', gate: 'not-allowlisted' },
        () => service.prepare(job(hash)),
        40,
      );
    });

    it('41 prepare quarantines a conversion with no provider identity', async () => {
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { conversion_id: '', provider_conversion_id: '' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '41-prepare-invalid-identity',
        { entry: 'prepare', gate: 'invalid-identity' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        41,
      );
    });

    it('42 prepare quarantines a member that conflicts with the stored state', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: DECOY,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
      });
      await step(
        '42-prepare-conflicting-user',
        { entry: 'prepare', gate: 'conflicting-user' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        42,
      );
    });

    it('43 prepare marks an existing state unlinked when the member row is gone', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        score_active: true,
        frozen_score: 15,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_conversion_at: CONVERTED,
      });
      await step(
        '43-prepare-unlinked-member',
        { entry: 'prepare', gate: 'unlinked' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        43,
      );
    });

    it('44 prepare quarantines a conversion with no time', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { datetime_conversion: '' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '44-prepare-missing-time',
        { entry: 'prepare', gate: 'missing-time' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        44,
      );
    });

    it('45 prepare quarantines a currency it cannot score', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $set: { currency: 'TH' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '45-prepare-bad-currency',
        { entry: 'prepare', gate: 'bad-currency' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        45,
      );
    });

    it('46 prepare quarantines a legacy point owned by someone else', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedPoint({
        _id: POINT,
        user_id: DECOY,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: 640301,
      });
      await step(
        '46-prepare-legacy-other-member',
        { entry: 'prepare', gate: 'legacy-other-member' },
        () => service.prepare(job(hash)),
        46,
      );
    });

    it('47 prepare quarantines a negative legacy point', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: -1,
        type: 'add',
        action: 'purchase',
        conversion_id: 640301,
      });
      await step(
        '47-prepare-legacy-negative',
        { entry: 'prepare', gate: 'legacy-negative' },
        () => service.prepare(job(hash)),
        47,
      );
    });

    it('48 apply refuses a conversion that disappeared', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '48-apply-source-gone',
        { entry: 'applyPreparedInSession', gate: 'source-gone' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await conversions.collection.deleteOne({ _id: CONVERSION });
          await ctx.tx.run((tx) =>
            service.applyPreparedInSession(prepared as never, tx),
          );
        },
        48,
      );
    });

    it('49 apply refuses a quest whose config drifted', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '49-apply-config-drift',
        { entry: 'applyPreparedInSession', gate: 'config-drift' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await quests.collection.updateOne(
            { _id: QUEST },
            {
              $set: {
                'provisional_scoring.window_end_exclusive_at': new Date(
                  '2026-12-02T00:00:00.000Z',
                ),
              },
            },
          );
          await ctx.tx.run((tx) =>
            service.applyPreparedInSession(prepared as never, tx),
          );
        },
        49,
      );
    });

    it('50 apply refuses a conversion whose payload drifted', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '50-apply-source-drift',
        { entry: 'applyPreparedInSession', gate: 'source-drift' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await conversions.collection.updateOne(
            { _id: CONVERSION },
            { $set: { sale_amount: 101 } },
          );
          await ctx.tx.run((tx) =>
            service.applyPreparedInSession(prepared as never, tx),
          );
        },
        50,
      );
    });

    it('51 apply returns duplicate when the snapshot lands before commit', async () => {
      await seedUsers();
      // Version 2, so a version-1 row can sort ahead of the member's row.
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: { ...scoring(), projection_version: 2 },
      });
      // The duplicate answer reports the member's version-2 projection score
      // (17). Three rows differ from it in one key alone: an earlier quest,
      // an earlier member with a higher score, and version 1. The read can be
      // served in insertion order or by the quest/version/member and
      // quest/version/score indexes, and each row comes first in all three.
      await projections.collection.insertMany([
        projectionRow(
          '64b1000000000000000000fb',
          new Types.ObjectId('64b1000000000000000000a0'),
          MEMBER,
          2,
          3,
        ),
        projectionRow(
          '64b1000000000000000000fc',
          QUEST,
          new Types.ObjectId('64b1000000000000000000b0'),
          2,
          50,
        ),
        projectionRow('64b1000000000000000000fd', QUEST, MEMBER, 1, 9),
        projectionRow('64b1000000000000000000fe', QUEST, MEMBER, 2, 17),
      ]);
      await step(
        '51-apply-duplicate',
        { entry: 'applyPreparedInSession', gate: 'duplicate' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await states.collection.insertOne({
            _id: DECOY_STATE,
            quest_id: QUEST,
            conversion_id: CONVERSION,
            user_id: MEMBER,
            projection_version: 2,
            source_payload_hash: hash,
            score_active: true,
            frozen_score: 100,
          });
          return ctx.tx.run((tx) =>
            service.applyPreparedInSession(prepared as never, tx),
          );
        },
        51,
      );
    });

    it('52 the worker updates a stored state instead of inserting one', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // Stored first: the same conversion's state on another quest, with the
      // same stored hash. The compare-and-swap names its row by `_id` and the
      // hash, so a filter on the hash alone would update this row instead.
      await states.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000f5'),
        quest_id: OTHER_QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 40,
        epoch: 1,
        merchant_id: 9,
      });
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        epoch: 1,
        merchant_id: 9,
        score_input_hash: 'b'.repeat(64),
        score_conversion_at: CONVERTED,
        last_observed_at: CONVERTED,
      });
      await seedJob(hash, { source_transition_version: 2 });
      await step(
        '52-drain-updates-state',
        { entry: 'scheduledDrain', case: 'update-state' },
        () => worker.scheduledDrain(),
        52,
      );
    });

    it('53 prepare keeps a stored identity when the conversion cannot name one', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { conversion_id: '', provider_conversion_id: '' } },
      );
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:stored',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: false,
        frozen_score: 15,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
      });
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '53-prepare-reuses-stored-identity',
        { entry: 'prepare', gate: 'stored-identity' },
        () =>
          service.prepare(
            job(coordinator.sourcePayloadHash(stored as never), {
              source_transition_version: 2,
            }),
          ),
        53,
      );
    });

    it('54 prepare quarantines a user id that is not an ObjectId', async () => {
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        {
          $unset: { conversion_id: '', provider_conversion_id: '' },
        },
      );
      const baseStored = (await conversions.collection.findOne({
        _id: CONVERSION,
      })) as Record<string, unknown>;
      const mockedStored = { ...baseStored, user_id: 'not-an-object-id' };
      jest.spyOn(engine, 'findConversionById').mockResolvedValue(mockedStored);
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:stored',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: false,
        frozen_score: 15,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
      });
      const hash = coordinator.sourcePayloadHash(mockedStored as never);
      await step(
        '54-prepare-user-id-not-an-object-id',
        { entry: 'prepare', gate: 'user-id-not-object-id' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        54,
      );
    });

    it('55 prepare quarantines a currency that is not text', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $set: { currency: 764 } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      const hash = coordinator.sourcePayloadHash(stored as never);
      await step(
        '55-prepare-currency-not-text',
        { entry: 'prepare', gate: 'currency-not-text' },
        () => service.prepare(job(hash)),
        55,
      );
    });

    it('56 a bad currency keeps the previous active score', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $set: { currency: 'TH' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      const hash = coordinator.sourcePayloadHash(stored as never);
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_conversion_at: CONVERTED,
      });
      await step(
        '56-prepare-bad-currency-keeps-score',
        { entry: 'prepare', gate: 'bad-currency-previous-score' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        56,
      );
    });

    it('57 prepare reuses a stored score when the input has not changed', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      const inputHash = stableScorePayloadHash({
        sale_amount: 100,
        currency: 'THB',
        conversion_at: CONVERTED.toISOString(),
      });
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_input_hash: inputHash,
        score_conversion_at: CONVERTED,
      });
      await step(
        '57-prepare-reuses-stored-score',
        { entry: 'prepare', gate: 'reuse-score' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        57,
      );
    });

    async function applyAfter(
      hash: string,
      mutate: () => Promise<void>,
      extra: Record<string, unknown> = {},
    ): Promise<unknown> {
      const prepared = await service.prepare(job(hash, extra));
      await mutate();
      return ctx.tx.run((tx) =>
        service.applyPreparedInSession(prepared as never, tx),
      );
    }

    it('58 apply rejects a version that conflicts at commit', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '58-apply-version-conflict',
        { entry: 'applyPreparedInSession', gate: 'version-conflict' },
        () =>
          applyAfter(
            hash,
            async () => {
              await states.collection.insertOne({
                _id: DECOY_STATE,
                quest_id: QUEST,
                conversion_id: CONVERSION,
                user_id: MEMBER,
                projection_version: 1,
                source_payload_hash: 'c'.repeat(64),
                source_transition_version: 1,
              });
            },
            { source_transition_version: 1 },
          ),
        58,
      );
    });

    it('59 apply rejects an attribution change at commit', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '59-apply-attribution-changed',
        { entry: 'applyPreparedInSession', gate: 'attribution-changed' },
        () =>
          applyAfter(
            hash,
            async () => {
              await states.collection.insertOne({
                _id: DECOY_STATE,
                quest_id: QUEST,
                conversion_id: CONVERSION,
                user_id: DECOY,
                projection_version: 1,
                source_payload_hash: 'c'.repeat(64),
                source_transition_version: 1,
              });
            },
            { source_transition_version: 2 },
          ),
        59,
      );
    });

    it('60 apply refuses to commit when the state compare-and-swap loses', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      jest.spyOn(engine, 'updateState').mockResolvedValue({
        matchedCount: 0,
      });
      await step(
        '60-apply-state-cas-lost',
        { entry: 'applyPreparedInSession', gate: 'state-cas-lost' },
        () =>
          applyAfter(
            hash,
            async () => {
              await states.collection.insertOne({
                _id: DECOY_STATE,
                quest_id: QUEST,
                conversion_id: CONVERSION,
                user_id: MEMBER,
                projection_version: 1,
                source_payload_hash: 'c'.repeat(64),
                source_transition_version: 1,
                score_active: true,
                frozen_score: 10,
                epoch: 1,
              });
            },
            { source_transition_version: 2 },
          ),
        60,
      );
    });

    it('61 a member change inside the refresh writes nothing', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      const real = engine.findPointById.bind(engine);
      let reads = 0;
      jest.spyOn(engine, 'findPointById').mockImplementation(async (id, tx) => {
        reads += 1;
        const row = await real(id, tx);
        if (reads >= 2 && row) {
          (row as { user_id: unknown }).user_id = DECOY;
        }
        return row;
      });
      await step(
        '61-refresh-member-changed',
        { entry: 'refreshPointDerivedProjection', gate: 'member-changed' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        61,
      );
    });

    it('62 a quest frozen inside the refresh writes nothing', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      const real = engine.findQuestById.bind(engine);
      jest.spyOn(engine, 'findQuestById').mockImplementation(async (id, tx) => {
        const row = await real(id, tx);
        if (row && tx) {
          const scoringObj = (
            row as {
              provisional_scoring: { state: string; frozen_at?: Date };
            }
          ).provisional_scoring;
          scoringObj.state = 'frozen';
          scoringObj.frozen_at = GRACE;
        }
        return row;
      });
      await step(
        '62-refresh-quest-frozen-inside',
        { entry: 'refreshPointDerivedProjection', gate: 'frozen-inside' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        62,
      );
    });

    it('63 a heartbeat that rejects with a non-error stops the scan', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      let renewals = 0;
      const realRenew = engine.renewPointGapLease.bind(engine);
      jest
        .spyOn(engine, 'renewPointGapLease')
        .mockImplementation((key, token, expiresAt) => {
          renewals += 1;
          if (renewals === 1) return Promise.reject('down');
          return realRenew(key, token, expiresAt);
        });
      let release: (value: number) => void = () => undefined;
      const hung = new Promise<number>((resolve) => {
        release = resolve;
      });
      const refresh = jest
        .spyOn(service, 'refreshPointDerivedProjection')
        .mockReturnValue(hung);
      await step(
        '63-scan-heartbeat-not-an-error',
        { entry: 'scheduledPointGapScan', lease: 'heartbeat-not-an-error' },
        async () => {
          const scan = scanner.scheduledPointGapScan();
          for (let i = 0; i < 500 && refresh.mock.calls.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (refresh.mock.calls.length === 0 || !beat) {
            throw new Error('the lease heartbeat was never scheduled');
          }
          beat();
          await new Promise((resolve) => setTimeout(resolve, 50));
          release(0);
          await scan;
        },
        63,
      );
    });

    it('64 a priced merchant is not read back from the offer catalogue', async () => {
      await seedUsers();
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: scoring(),
        tasks: [
          {
            task_type: 'brand_purchase',
            merchant_id: 9,
            points: 10,
            enabled: true,
          },
        ],
      });
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        score_active: true,
        frozen_score: 100,
        merchant_id: 9,
        source_payload_hash: 'a'.repeat(64),
      });
      await states.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000f2'),
        quest_id: QUEST,
        conversion_id: DECOY_CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        score_active: true,
        frozen_score: 20,
        merchant_id: 8,
        source_payload_hash: 'b'.repeat(64),
      });
      await states.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000f3'),
        quest_id: QUEST,
        conversion_id: new Types.ObjectId('64b1000000000000000000c3'),
        user_id: DECOY,
        projection_version: 1,
        score_active: true,
        frozen_score: 999,
        merchant_id: 8,
        source_payload_hash: 'd'.repeat(64),
      });
      await offers.collection.insertMany([
        {
          _id: new Types.ObjectId('64b100000000000000000081'),
          merchant_id: 8,
          extra_point: 4,
          disabled: false,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000082'),
          merchant_id: 8,
          extra_point: 50,
          disabled: true,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000083'),
          merchant_id: 8,
          extra_point: 40,
          disabled: false,
          status: 'rejected',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000084'),
          merchant_id: 8,
          extra_point: 1,
          disabled: false,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000085'),
          merchant_id: 9,
          extra_point: 100,
          disabled: false,
          status: 'approved',
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '64-rebuild-priced-merchant-not-queried',
        { entry: 'scheduledPointGapScan', gate: 'priced-merchant' },
        () => scanner.scheduledPointGapScan(),
        64,
      );
    });

    it('65 prepare reuses a stored rate when the conversion instant has not moved', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 7,
        fx_currency: 'THB',
        fx_rate_to_thb: 2,
        fx_source: 'stored-rate',
        fx_as_of: CONVERTED,
        score_input_hash: 'b'.repeat(64),
        score_conversion_at: CONVERTED,
      });
      await step(
        '65-prepare-reuses-stored-rate',
        { entry: 'prepare', gate: 'reuse-fx' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        65,
      );
    });

    it('66 apply refuses an event that already exists without a state', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '66-apply-event-already-exists',
        { entry: 'applyPreparedInSession', gate: 'event-already-exists' },
        () =>
          applyAfter(hash, async () => {
            const prepared = await service.prepare(job(hash));
            if (prepared.outcome !== 'apply') {
              throw new Error(`prepare returned ${prepared.outcome}`);
            }
            const transition = deriveQuestScoreTransition(
              null,
              prepared.score_active,
              prepared.score,
            );
            // The natural event apply wrote for this transition, with no
            // compensation after it.
            await events.collection.insertOne(
              appliedEvent(
                '64b1000000000000000000e2',
                prepared,
                transition,
                APPLIED_AT,
              ),
            );
          }),
        66,
      );
    });

    it('67 a missing quote keeps the previous active score', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_input_hash: 'b'.repeat(64),
        score_conversion_at: new Date('2026-08-01T00:00:00.000Z'),
      });
      jest
        .spyOn(DefaultQuestFxRateProvider.prototype, 'quoteToThb')
        .mockResolvedValue(null);
      await step(
        '67-prepare-quote-missing-keeps-score',
        { entry: 'prepare', gate: 'quote-missing-previous-score' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        67,
      );
    });

    it('68 apply refuses a replay event that already exists', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '68-apply-replay-event-already-exists',
        { entry: 'applyPreparedInSession', gate: 'replay-event-exists' },
        () =>
          applyAfter(hash, async () => {
            const prepared = await service.prepare(job(hash));
            if (prepared.outcome !== 'apply') {
              throw new Error(`prepare returned ${prepared.outcome}`);
            }
            const transition = deriveQuestScoreTransition(
              null,
              prepared.score_active,
              prepared.score,
            );
            const natural = appliedEvent(
              '64b1000000000000000000e2',
              prepared,
              transition,
              APPLIED_AT,
            );
            await events.collection.insertMany([
              natural,
              compensationEvent(
                '64b1000000000000000000e3',
                'compensation-1',
                natural,
                null,
              ),
              // Round 3 (#6905 N6): the generation-1 replay in the shape
              // apply writes, with the compensation's quest, conversion,
              // version and hash and `event_kind: 'score_transition_replay'`.
              // The count must see the compensation alone. A count that also
              // takes the replay makes the generation 2, whose event does not
              // exist, so apply commits instead of refusing.
              appliedEvent(
                '64b1000000000000000000e4',
                prepared,
                transition,
                REPLAYED_AT,
                1,
              ),
            ]);
          }),
        68,
      );
    });

    async function refuseWrites(
      collection: string,
      validator: Record<string, unknown>,
    ): Promise<void> {
      const constraint = `chk_refuse_${collection}_${refuseConstraints.length}`;
      const tbl = pgTable(collection, ctx.schema);
      const cname = pgTable(constraint, undefined);
      const statusCond = validator.status as
        Record<string, unknown> | undefined;
      if (
        collection === 'quest_provisional_score_jobs' &&
        statusCond?.$ne === 'completed'
      ) {
        await ctx.db.execute(
          pgSql`ALTER TABLE ${tbl} ADD CONSTRAINT ${cname} CHECK (status <> 'completed') NOT VALID`,
        );
      } else {
        await ctx.db.execute(
          pgSql`ALTER TABLE ${tbl} ADD CONSTRAINT ${cname} CHECK (false) NOT VALID`,
        );
      }
      refuseConstraints.push({ table: collection, constraint });
    }

    it('69 prepare quarantines a policy-valid quest that is not on the env list', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '69-prepare-quest-id-not-allowlisted',
        { entry: 'prepare', gate: 'quest-id' },
        () => service.prepare(job(hash)),
        69,
        { QUEST_PROVISIONAL_SCORE_QUEST_IDS: '64b1000000000000000000a9' },
      );
    });

    it('70 prepare closes when the observation is the grace instant', async () => {
      const grace = new Date('2026-07-10T00:00:00.000Z');
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: {
          ...scoring('shadow', grace),
          window_end_exclusive_at: new Date('2026-07-01T00:00:00.000Z'),
        },
      });
      const hash = await seedConversion();
      await step(
        '70-prepare-grace-boundary',
        { entry: 'prepare', gate: 'grace-boundary' },
        () => service.prepare(job(hash, { observed_at: grace })),
        70,
      );
    });

    it('71 a refused state insert rolls the event back', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      await refuseWrites('quest_conversion_score_states', {
        frozen_score: { $type: 'string' },
      });
      await step(
        '71-apply-state-insert-refused',
        { entry: 'scheduledDrain', store: 'state-insert-refused' },
        () => worker.scheduledDrain(),
        71,
      );
    });

    it('72 a refused projection write rolls the event and the new state back', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      await refuseWrites('quest_user_score_projections', {
        score: { $type: 'string' },
      });
      await step(
        '72-apply-projection-refused',
        { entry: 'scheduledDrain', store: 'projection-refused' },
        () => worker.scheduledDrain(),
        72,
      );
    });

    it('73 a refused projection write rolls a state update back', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 10,
        epoch: 1,
        canonical_provider_identity: 'involve:default:640301',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
      });
      await seedJob(hash, { source_transition_version: 2 });
      await refuseWrites('quest_user_score_projections', {
        score: { $type: 'string' },
      });
      await step(
        '73-apply-state-update-refused',
        { entry: 'scheduledDrain', store: 'state-update-refused' },
        () => worker.scheduledDrain(),
        73,
      );
    });

    it('74 a refused job completion rolls the event, the state and the projection back', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      await refuseWrites('quest_provisional_score_jobs', {
        status: { $ne: 'completed' },
      });
      await step(
        '74-apply-job-completion-refused',
        { entry: 'scheduledDrain', store: 'job-completion-refused' },
        () => worker.scheduledDrain(),
        74,
        undefined,
        { ignoreErrorMessage: true },
      );
    });

    it('75 a projection total keeps the threshold, the offer and every decoy', async () => {
      await seedUsers();
      await seedQuest();
      await projections.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000f9'),
        quest_id: QUEST,
        user_id: MEMBER,
        projection_version: 1,
        conversion_points: 0,
        merchant_bonus_points: 0,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 1,
        active_merchant_ids: [],
        source_high_water: 'seed',
        point_source_high_water: 'seed',
        projected_at: new Date('2026-01-01T00:00:00.000Z'),
      });
      await states.collection.insertMany([
        {
          _id: DECOY_STATE,
          quest_id: QUEST,
          conversion_id: CONVERSION,
          user_id: MEMBER,
          projection_version: 1,
          score_active: true,
          frozen_score: 300,
          merchant_id: 9,
          source_payload_hash: 'a'.repeat(64),
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000f2'),
          quest_id: QUEST,
          conversion_id: DECOY_CONVERSION,
          user_id: MEMBER,
          projection_version: 1,
          score_active: false,
          frozen_score: 999,
          merchant_id: 9,
          source_payload_hash: 'b'.repeat(64),
        },
        // Merchants 7 and 6, priced by the two offers that lack a field below.
        {
          _id: new Types.ObjectId('64b1000000000000000000f6'),
          quest_id: QUEST,
          conversion_id: new Types.ObjectId('64b1000000000000000000c3'),
          user_id: MEMBER,
          projection_version: 1,
          score_active: true,
          frozen_score: 10,
          merchant_id: 7,
          source_payload_hash: 'c'.repeat(64),
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000f7'),
          quest_id: QUEST,
          conversion_id: new Types.ObjectId('64b1000000000000000000c4'),
          user_id: MEMBER,
          projection_version: 1,
          score_active: true,
          frozen_score: 20,
          merchant_id: 6,
          source_payload_hash: 'd'.repeat(64),
        },
      ]);
      const hidden = new Types.ObjectId('64b100000000000000000086');
      await quests.collection.updateOne(
        { _id: QUEST },
        { $set: { hidden_backup_offer_ids: [hidden.toHexString()] } },
      );
      await offers.collection.insertMany([
        {
          _id: new Types.ObjectId('64b100000000000000000081'),
          merchant_id: 9,
          extra_point: 4,
          disabled: false,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000082'),
          merchant_id: 9,
          extra_point: 50,
          disabled: true,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000083'),
          merchant_id: 9,
          extra_point: 40,
          disabled: false,
          status: 'pending_review',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000084'),
          merchant_id: 9,
          extra_point: 1,
          disabled: false,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b100000000000000000085'),
          merchant_id: 8,
          extra_point: 90,
          disabled: false,
          status: 'approved',
        },
        {
          _id: hidden,
          merchant_id: 9,
          extra_point: 80,
          disabled: false,
          status: 'approved',
        },
        // Missing-field rows (#6905 N3): Offer.disabled has no default and
        // Offer.status defaults to 'approved', so a stored offer may lack
        // either. `$ne: true` and `$nin` keep such a row. Each is the only
        // price for its merchant, so a read that skips a missing field
        // changes merchant_bonus_points.
        {
          _id: new Types.ObjectId('64b10000000000000000008a'),
          merchant_id: 7,
          extra_point: 16,
          status: 'approved',
        },
        {
          _id: new Types.ObjectId('64b10000000000000000008b'),
          merchant_id: 6,
          extra_point: 32,
          disabled: false,
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 80,
        type: 'add',
        action: 'reward_quest_social:follow',
        createdAt: POINT_CREATED,
        updatedAt: new Date('2026-07-20T00:00:00.000Z'),
      });
      await step(
        '75-projection-threshold-and-offer-bonus',
        { entry: 'scheduledPointGapScan', gate: 'projection-total' },
        () => scanner.scheduledPointGapScan(),
        75,
      );
    });

    it('76 a version-2 projection is not the row a version-1 rebuild writes', async () => {
      await seedUsers();
      await seedQuest();
      await projections.collection.insertOne({
        _id: new Types.ObjectId('64b1000000000000000000fa'),
        quest_id: QUEST,
        user_id: MEMBER,
        projection_version: 2,
        conversion_points: 0,
        merchant_bonus_points: 0,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 7,
        active_merchant_ids: [],
        source_high_water: 'seed',
        point_source_high_water: 'seed',
        projected_at: new Date('2026-01-01T00:00:00.000Z'),
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '76-projection-version-decoy',
        { entry: 'scheduledPointGapScan', gate: 'projection-version' },
        () => scanner.scheduledPointGapScan(),
        76,
      );
    });

    it('77 refresh without an observed time uses the point clock', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 3,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
      });
      await step(
        '77-refresh-accepted-at-fallback',
        { entry: 'refreshPointDerivedProjection', gate: 'accepted-at' },
        async () => {
          await service.refreshPointDerivedProjection(POINT);
          await service.refreshPointDerivedProjection(DECOY_POINT);
        },
        77,
      );
    });

    it('78 a negative stored score refuses the projection', async () => {
      await seedUsers();
      await seedQuest();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        score_active: true,
        frozen_score: 0,
        merchant_id: 9,
        source_payload_hash: 'a'.repeat(64),
      });
      jest.spyOn(engine, 'findStates').mockResolvedValueOnce([
        {
          _id: DECOY_STATE,
          quest_id: QUEST,
          conversion_id: CONVERSION,
          user_id: MEMBER,
          projection_version: 1,
          score_active: true,
          frozen_score: -30,
          merchant_id: 9,
          source_payload_hash: 'a'.repeat(64),
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '78-projection-invalid',
        { entry: 'scheduledPointGapScan', gate: 'invalid-projection' },
        () => scanner.scheduledPointGapScan(),
        78,
      );
    });

    it('79 the worker writes a replay event after an operator compensation', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // The state the operator rollback restored, so its compensation carries
      // this state's values.
      const previous = {
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 100,
        epoch: 1,
        canonical_provider_identity: 'involve:default:640301',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_input_hash: 'b'.repeat(64),
        score_conversion_at: new Date('2026-08-01T00:00:00.000Z'),
      };
      await states.collection.insertOne(previous);
      const prepared = await service.prepare(
        job(hash, { source_transition_version: 2 }),
      );
      if (prepared.outcome !== 'apply') {
        throw new Error(`prepare returned ${prepared.outcome}`);
      }
      const transition = deriveQuestScoreTransition(
        {
          score_active: true,
          frozen_score: 100,
          epoch: 1,
          source_payload_hash: 'a'.repeat(64),
        },
        prepared.score_active,
        prepared.score,
      );
      // The natural event has no `event_kind`, like every natural event
      // apply writes: K4 (a count that keeps rows without the kind) counts it.
      const natural = appliedEvent(
        '64b1000000000000000000e2',
        prepared,
        transition,
        APPLIED_AT,
      );
      const compensation = compensationEvent(
        '64b1000000000000000000e3',
        'compensation-1',
        natural,
        previous,
      );
      await events.collection.insertMany([
        natural,
        compensation,
        // Four compensations the count must not see, each differing from the
        // one above in one field alone: another quest, another conversion,
        // version 2, another payload. Counting one makes the replay
        // generation 2, so the replay event gets another key.
        ...[
          { quest_id: OTHER_QUEST },
          { conversion_id: DECOY_CONVERSION },
          { projection_version: 2 },
          { source_payload_hash: 'd'.repeat(64) },
        ].map((change, index) => ({
          ...compensation,
          _id: new Types.ObjectId(`64b1000000000000000000e${index + 5}`),
          event_key: String(index + 1).repeat(64),
          ...change,
        })),
      ]);
      await seedJob(hash, { source_transition_version: 2 });
      await step(
        '79-apply-replay-event',
        { entry: 'scheduledDrain', gate: 'replay' },
        () => worker.scheduledDrain(),
        79,
      );
    });

    it('80 a quest outside shadow and live is not refreshed', async () => {
      await seedUsers();
      await quests.collection.insertMany([
        { _id: QUEST, provisional_scoring: scoring('shadow') },
        {
          _id: new Types.ObjectId('64b1000000000000000000a6'),
          provisional_scoring: {
            ...scoring('shadow'),
            state: 'paused',
          },
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '80-refresh-state-filter',
        { entry: 'refreshPointDerivedProjection', gate: 'state-filter' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        80,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: [
            QUEST.toHexString(),
            '64b1000000000000000000a6',
          ].join(','),
        },
      );
    });

    it('81 a refunded quest-task row is the only scan match', async () => {
      await seedUsers();
      await seedQuest();
      const key = `quest:${QUEST.toHexString()}:task:t1:referrer:${DECOY.toHexString()}`;
      const d8Id = new Types.ObjectId('64b1000000000000000000d8');
      await seedPoint({
        _id: d8Id,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `quest:${QUEST.toHexString()}:task:t0:referrer:${DECOY.toHexString()}`,
        createdAt: POINT_CREATED,
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 5,
        type: 'remove',
        action: 'quest_task_v2',
        idempotency_key: key,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      const realFindPoints = engine.findPoints.bind(engine);
      jest
        .spyOn(engine, 'findPoints')
        .mockImplementation(async (filter, tx) => {
          const rows = (await realFindPoints(filter, tx)) as Array<
            Record<string, unknown>
          >;
          return rows.map((r) =>
            String(r._id) === d8Id.toHexString()
              ? { ...r, idempotency_key: key }
              : r,
          );
        });
      await step(
        '81-scan-task-remove',
        { entry: 'scheduledPointGapScan', branch: 'quest-task-remove' },
        () => scanner.scheduledPointGapScan(),
        81,
      );
    });

    it('82 a social removal is not a scan match', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 5,
        type: 'remove',
        action: 'reward_quest_social:follow',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '82-scan-social-remove',
        { entry: 'scheduledPointGapScan', branch: 'social-remove' },
        () => scanner.scheduledPointGapScan(),
        82,
      );
    });

    /**
     * The refresh judges grace twice: the candidate query's
     * `arrival_grace_end_at` filter (`service.ts:730-732`), then
     * `questRefreshAccepts` on the quest the transaction reads
     * (`service.ts:763-771`). Both read the same row under the frozen clock,
     * so only a quest that changes between the two reads shows either one
     * alone. The transaction reads the quest through `findById`; the query
     * does not.
     */
    function questInsideRefresh(
      edit: (scoring: Record<string, unknown>, questId: string) => void,
    ): void {
      const real = engine.findQuestById.bind(engine);
      jest.spyOn(engine, 'findQuestById').mockImplementation(async (id, tx) => {
        const row = await real(id, tx);
        if (row && tx) {
          edit(
            (row as { provisional_scoring: Record<string, unknown> })
              .provisional_scoring,
            String((row as { _id: unknown })._id),
          );
        }
        return row;
      });
    }

    it('83 a grace that closes inside the refresh writes nothing', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      // The stored grace is open, so the query keeps the quest. Inside the
      // transaction it has closed (2026-11-14, before now), while the window
      // still holds the point's time (2026-11-10): only the grace test of
      // questRefreshAccepts turns it away.
      questInsideRefresh((scoring) => {
        scoring.window_end_exclusive_at = new Date('2026-11-12T00:00:00.000Z');
        scoring.arrival_grace_end_at = new Date('2026-11-14T00:00:00.000Z');
      });
      await step(
        '83-refresh-grace-closed-inside',
        { entry: 'refreshPointDerivedProjection', gate: 'grace-closed-inside' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        83,
      );
    });

    it('84 a grace closed at the query stays closed when the transaction reads it open', async () => {
      await seedUsers();
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: {
          ...scoring('shadow', new Date('2026-11-14T00:00:00.000Z')),
          window_end_exclusive_at: new Date('2026-11-12T00:00:00.000Z'),
        },
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      // The stored grace closed on 2026-11-14, so the query leaves the quest
      // out. Read inside a transaction it would be open again, so only the
      // query's grace filter turns it away.
      questInsideRefresh((scoring) => {
        scoring.arrival_grace_end_at = GRACE;
      });
      await step(
        '84-refresh-grace-closed-at-query',
        { entry: 'refreshPointDerivedProjection', gate: 'grace-closed-query' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        84,
      );
    });

    it('85 the threshold bonus starts at exactly 300, and a 2-point offer counts', async () => {
      await seedUsers();
      await seedQuest();
      // 298 + a 2-point offer is 300 for the member, and 297 + 2 is 299 for
      // the other member, so `>= 300` and the offer's `extra_point > 1` are
      // each pinned at their boundary by a projection row.
      await states.collection.insertMany([
        {
          _id: DECOY_STATE,
          quest_id: QUEST,
          conversion_id: CONVERSION,
          user_id: MEMBER,
          projection_version: 1,
          score_active: true,
          frozen_score: 298,
          merchant_id: 9,
          source_payload_hash: 'a'.repeat(64),
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000f2'),
          quest_id: QUEST,
          conversion_id: DECOY_CONVERSION,
          user_id: DECOY,
          projection_version: 1,
          score_active: true,
          frozen_score: 297,
          merchant_id: 9,
          source_payload_hash: 'b'.repeat(64),
        },
      ]);
      await offers.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000087'),
        merchant_id: 9,
        extra_point: 2,
        disabled: false,
        status: 'approved',
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 10,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: new Date(POINT_UPDATED.getTime() - 1000),
      });
      await step(
        '85-projection-threshold-boundary',
        { entry: 'scheduledPointGapScan', gate: 'threshold-boundary' },
        () => scanner.scheduledPointGapScan(),
        85,
      );
    });

    it('86 prepare keeps the stored member when the conversion loses its user id', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { user_id: '' } },
      );
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_conversion_at: CONVERTED,
      });
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      // `conversion.user_id ?? previous?.user_id` (service.ts:277): the stored
      // member stays on the state and the score goes inactive, instead of a
      // quarantine that would leave the stored score counted.
      await step(
        '86-prepare-keeps-stored-member',
        { entry: 'prepare', gate: 'stored-member' },
        () =>
          service.prepare(
            job(coordinator.sourcePayloadHash(stored as never), {
              source_transition_version: 2,
            }),
          ),
        86,
      );
    });

    it('87 a missing quote with no stored score quarantines the job', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // Step 67 is the same quote with a stored active score, which keeps it.
      jest
        .spyOn(DefaultQuestFxRateProvider.prototype, 'quoteToThb')
        .mockResolvedValue(null);
      await step(
        '87-prepare-quote-missing-quarantines',
        { entry: 'prepare', gate: 'quote-missing-no-score' },
        () => service.prepare(job(hash)),
        87,
      );
    });

    it('88 a conversion with no user id and no stored state is missing attribution', async () => {
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { user_id: '' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      // Step 54 is the other code: a user id that is not an ObjectId.
      await step(
        '88-prepare-missing-user-attribution',
        { entry: 'prepare', gate: 'missing-user' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        88,
      );
    });

    it('89 prepare quarantines each invalid quest config, one conjunct at a time', async () => {
      await seedUsers();
      const hash = await seedConversion();
      const valid = scoring();
      // Each case breaks one conjunct of assertQuestConfig
      // (`service.ts:890-910`) and keeps every other one valid; the two `>=`
      // cases sit at equality. A dropped conjunct changes that case's answer.
      const cases: Array<[string, Record<string, unknown> | null]> = [
        ['no provisional_scoring', null],
        ['projection_version 1.5', { ...valid, projection_version: 1.5 }],
        ['projection_version 0', { ...valid, projection_version: 0 }],
        ['state paused', { ...valid, state: 'paused' }],
        [
          'window_start_at is text',
          { ...valid, window_start_at: WINDOW_START.toISOString() },
        ],
        [
          'window_end_exclusive_at is text',
          { ...valid, window_end_exclusive_at: WINDOW_END.toISOString() },
        ],
        [
          'arrival_grace_end_at is text',
          { ...valid, arrival_grace_end_at: GRACE.toISOString() },
        ],
        ['window starts at its end', { ...valid, window_start_at: WINDOW_END }],
        [
          'grace at the window end',
          { ...valid, arrival_grace_end_at: WINDOW_END },
        ],
        ['frozen with no frozen_at', { ...valid, state: 'frozen' }],
        ['frozen_at while shadow', { ...valid, frozen_at: GRACE }],
        ['economics_epoch 0', { ...valid, economics_epoch: 0 }],
      ];
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: valid,
      });
      await step(
        '89-prepare-invalid-quest-config',
        {
          entry: 'prepare',
          gate: 'invalid-quest-config',
          cases: cases.map(([name]) => name),
        },
        async () => {
          const outcomes: Record<string, unknown> = {};
          for (const [name, config] of cases) {
            await quests.collection.updateOne(
              { _id: QUEST },
              { $set: { provisional_scoring: config } },
            );
            outcomes[name] = await settled(() => service.prepare(job(hash)))();
          }
          return outcomes;
        },
        89,
      );
    });

    it('90 a rebuild counts each point source inside its window and no decoy', async () => {
      await seedUsers();
      await seedQuest();
      const inWindow = new Date('2026-07-20T00:00:00.000Z');
      const beforeStart = new Date(WINDOW_START.getTime() - 1);
      const award = (quest: Types.ObjectId, role = 'referrer') =>
        `quest:${quest.toHexString()}:task:t1:${role}:${DECOY.toHexString()}`;
      const row = (
        suffix: string,
        action: string,
        type: string,
        point: number,
        fields: Record<string, unknown>,
      ) => ({
        _id: new Types.ObjectId(`64b10000000000000000${suffix}`),
        user_id: MEMBER,
        point,
        type,
        action,
        ...fields,
      });
      // #6905 N1 and N3 (round 2). The member's rows, decoys first. Each
      // decoy fails one predicate of the rebuild's two point reads alone
      // (service.ts:988-1003, point-source.ts:63-87). A decoy that would be
      // added carries its own power of two, so the total names it; any other
      // makes sumRows refuse the read, and the refresh is rejected.
      await points.collection.insertMany([
        // Social read: updated before the window, at its end, a `remove`, the
        // prefix not at the start, and no updatedAt at all.
        row('9001', 'reward_quest_social:follow', 'add', 1, {
          createdAt: beforeStart,
          updatedAt: beforeStart,
        }),
        row('9002', 'reward_quest_social:follow', 'add', 2, {
          createdAt: inWindow,
          updatedAt: WINDOW_END,
        }),
        row('9003', 'reward_quest_social:follow', 'remove', 1, {
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('9004', 'legacy_reward_quest_social:follow', 'add', 1, {
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('9005', 'reward_quest_social:follow', 'add', 16, {
          createdAt: inWindow,
        }),
        // Flat referral read: created before the window, at its end, and with
        // no createdAt at all.
        row('9006', 'referral', 'add', 4, {
          createdAt: beforeStart,
          updatedAt: beforeStart,
        }),
        row('9007', 'referral', 'add', 8, {
          createdAt: WINDOW_END,
          updatedAt: WINDOW_END,
        }),
        row('9008', 'referral', 'add', 32, { updatedAt: inWindow }),
        // Quest-task read: another quest's award, this quest's buyer key, a
        // key outside the `quest:` namespace, another action, and no key.
        row('9009', 'quest_task_v2', 'add', 64, {
          idempotency_key: award(OTHER_QUEST),
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('900a', 'quest_task_v2', 'add', 1, {
          idempotency_key: award(QUEST, 'buyer'),
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('900b', 'quest_task_v2', 'add', 1, {
          idempotency_key: `partnersoft:${award(QUEST)}`,
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('900c', 'quest_task_v1', 'add', 1, {
          idempotency_key: `quest:${QUEST.toHexString()}:task:t0:referrer:${DECOY.toHexString()}`,
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        row('900d', 'quest_task_v2', 'add', 1, {
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
        // Counted: each window's first instant, and this quest's own award.
        row('9010', 'reward_quest_social:follow', 'add', 128, {
          createdAt: WINDOW_START,
          updatedAt: WINDOW_START,
        }),
        row('9011', 'referral', 'add', 256, {
          createdAt: WINDOW_START,
          updatedAt: WINDOW_START,
        }),
        row('9012', 'quest_task_v2', 'add', 512, {
          idempotency_key: award(QUEST),
          createdAt: inWindow,
          updatedAt: inWindow,
        }),
      ]);
      await seedPoint(referralPoint());
      // Another quest's projection of the member, stored first: the upsert
      // names its row by quest, member and version.
      await projections.collection.insertOne(
        projectionRow('64b1000000000000000000f8', OTHER_QUEST, MEMBER, 1, 3),
      );
      await step(
        '90-rebuild-point-source-decoys',
        { entry: 'refreshPointDerivedProjection', gate: 'point-source-decoys' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        90,
      );
    });

    it('91 a point from inside the grace, refreshed after it, is not refreshed', async () => {
      await seedUsers();
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: {
          ...scoring('shadow', CLOSED_GRACE),
          window_end_exclusive_at: CLOSED_END,
        },
      });
      await seedPoint(referralPoint());
      // #6905 N2 (a). The point's time (2026-11-13) is before the grace end
      // (2026-11-14), and now (2026-11-15) is after it. Grace is judged at the
      // later of the two (questRefreshGraceInstant, the #4940 fix), so the
      // query leaves the quest out and nothing is refreshed.
      await step(
        '91-refresh-after-grace-point-inside-it',
        {
          entry: 'refreshPointDerivedProjection',
          gate: 'grace-instant',
          observed_at: LATE_ARRIVAL.toISOString(),
        },
        () => service.refreshPointDerivedProjection(POINT, LATE_ARRIVAL),
        91,
      );
    });

    it('92 a grace that closes between the point and now inside the refresh writes nothing', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint(referralPoint());
      // #6905 N2 (b): step 83 with the older point time. The stored grace is
      // open, so the query keeps the quest. Inside the transaction it ends on
      // 2026-11-14, after the point's time (2026-11-13) and before now, so
      // only the later of the two closes it there.
      questInsideRefresh((scoring) => {
        scoring.window_end_exclusive_at = CLOSED_END;
        scoring.arrival_grace_end_at = CLOSED_GRACE;
      });
      await step(
        '92-refresh-grace-closed-inside-after-the-point',
        {
          entry: 'refreshPointDerivedProjection',
          gate: 'grace-instant-inside',
          observed_at: LATE_ARRIVAL.toISOString(),
        },
        () => service.refreshPointDerivedProjection(POINT, LATE_ARRIVAL),
        92,
      );
    });

    it('93 a grace closed between the point and now at the query stays closed when the transaction reads it open', async () => {
      await seedUsers();
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: {
          ...scoring('shadow', CLOSED_GRACE),
          window_end_exclusive_at: CLOSED_END,
        },
      });
      await seedPoint(referralPoint());
      // Step 84 with the older point time: the query's grace instant alone.
      // A query judged at the point's time would keep the quest, and the
      // transaction reads its grace as open.
      questInsideRefresh((scoring) => {
        scoring.arrival_grace_end_at = GRACE;
      });
      await step(
        '93-refresh-grace-closed-at-query-after-the-point',
        {
          entry: 'refreshPointDerivedProjection',
          gate: 'grace-instant-at-query',
          observed_at: LATE_ARRIVAL.toISOString(),
        },
        () => service.refreshPointDerivedProjection(POINT, LATE_ARRIVAL),
        93,
      );
    });

    it('94 a live quest is refreshed, and a quest off the policy or the allow-list is not', async () => {
      await seedUsers();
      const offPolicy = new Types.ObjectId('64b1000000000000000000a7');
      const unlisted = new Types.ObjectId('64b1000000000000000000a8');
      // #6905 N1: every other refresh reads a shadow quest. The two quests
      // stored before it each fail one predicate of the refresh query alone:
      // the policy (it is on the allow-list), and the allow-list.
      await quests.collection.insertMany([
        {
          _id: offPolicy,
          provisional_scoring: { ...scoring('shadow'), policy: 'manual_v1' },
        },
        { _id: unlisted, provisional_scoring: scoring('shadow') },
        { _id: QUEST, provisional_scoring: scoring('live') },
      ]);
      await seedPoint(referralPoint());
      await step(
        '94-refresh-live-quest',
        {
          entry: 'refreshPointDerivedProjection',
          gate: 'live-policy-allow-list',
        },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        94,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: [QUEST, offPolicy]
            .map((id) => id.toHexString())
            .join(','),
        },
      );
    });

    it('95 a grace equal to the refresh instant is closed, at the query and inside the transaction', async () => {
      await seedUsers();
      const atQuery = new Types.ObjectId('64b1000000000000000000ab');
      const inside = new Types.ObjectId('64b1000000000000000000ac');
      // The instant is now (the point is older). The first quest stores a
      // grace equal to now, so the query's `$gt` leaves it out, though the
      // transaction would read it open. The second stores an open grace and
      // reads one equal to now inside the transaction, where `>=` turns it
      // away.
      await quests.collection.insertMany([
        {
          _id: atQuery,
          provisional_scoring: {
            ...scoring('shadow', NOW),
            window_end_exclusive_at: CLOSED_END,
          },
        },
        { _id: inside, provisional_scoring: scoring('shadow') },
      ]);
      await seedPoint(referralPoint());
      questInsideRefresh((scoring, questId) => {
        if (questId === atQuery.toHexString()) {
          scoring.arrival_grace_end_at = GRACE;
        }
        if (questId === inside.toHexString()) {
          scoring.window_end_exclusive_at = CLOSED_END;
          scoring.arrival_grace_end_at = NOW;
        }
      });
      await step(
        '95-refresh-grace-at-the-instant',
        { entry: 'refreshPointDerivedProjection', gate: 'grace-boundary' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        95,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: [atQuery, inside]
            .map((id) => id.toHexString())
            .join(','),
        },
      );
    });

    it('96 the refresh window is judged at the query and again inside the transaction', async () => {
      await seedUsers();
      // The referral's own time.
      const at = POINT_CREATED;
      const justAfter = new Date(at.getTime() + 1);
      const id = (suffix: string) =>
        new Types.ObjectId(`64b10000000000000000${suffix}`);
      const quest = {
        startsAfter: id('9601'),
        endsBefore: id('9602'),
        endsAt: id('9603'),
        insideStartsAfter: id('9604'),
        insideEndsAt: id('9605'),
        frozen: id('9606'),
        startsAt: id('9607'),
      };
      // Each quest but the last fails one window or state predicate alone.
      // The first three store a window that misses the point's time (it
      // starts after it, ends before it, ends at it), and `frozen` a state the
      // query leaves out; inside the transaction each reads as open, so only
      // the query keeps them out. The next two store a window that holds the
      // point and read one that misses it inside the transaction (it starts
      // after it, ends at it), so only the transaction keeps them out. The
      // last starts at the point's own instant: the one quest refreshed.
      await quests.collection.insertMany([
        {
          _id: quest.startsAfter,
          provisional_scoring: {
            ...scoring('shadow'),
            window_start_at: justAfter,
          },
        },
        {
          _id: quest.endsBefore,
          provisional_scoring: {
            ...scoring('shadow'),
            window_end_exclusive_at: new Date('2026-11-01T00:00:00.000Z'),
          },
        },
        {
          _id: quest.endsAt,
          provisional_scoring: {
            ...scoring('shadow'),
            window_end_exclusive_at: at,
          },
        },
        {
          _id: quest.insideStartsAfter,
          provisional_scoring: scoring('shadow'),
        },
        { _id: quest.insideEndsAt, provisional_scoring: scoring('shadow') },
        { _id: quest.frozen, provisional_scoring: scoring('frozen') },
        {
          _id: quest.startsAt,
          provisional_scoring: { ...scoring('shadow'), window_start_at: at },
        },
      ]);
      await seedPoint(referralPoint());
      const opensInside = [quest.startsAfter, quest.endsBefore, quest.endsAt];
      questInsideRefresh((scoring, questId) => {
        if (
          opensInside.some((candidate) => candidate.toHexString() === questId)
        ) {
          scoring.window_start_at = WINDOW_START;
          scoring.window_end_exclusive_at = WINDOW_END;
        }
        if (questId === quest.insideStartsAfter.toHexString()) {
          scoring.window_start_at = justAfter;
        }
        if (questId === quest.insideEndsAt.toHexString()) {
          scoring.window_end_exclusive_at = at;
        }
        if (questId === quest.frozen.toHexString()) {
          scoring.state = 'shadow';
          delete scoring.frozen_at;
        }
      });
      await step(
        '96-refresh-window-at-query-and-inside',
        { entry: 'refreshPointDerivedProjection', gate: 'window-and-state' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        96,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: Object.values(quest)
            .map((candidate) => candidate.toHexString())
            .join(','),
        },
      );
    });

    it('97 a referral award paid after its quest window still moves that quest, and only it', async () => {
      await seedUsers();
      const broken = new Types.ObjectId('64b1000000000000000000ad');
      // The award names its quest, whose window ended on 2026-11-12; it was
      // paid on 2026-11-15, inside the grace. The refresh pins the quest by
      // the award's key, not by date: at the query, inside the transaction,
      // and in the rebuild's referral read. Another allow-listed quest with
      // an invalid config is stored first: a refresh that reads it is refused.
      await quests.collection.insertMany([
        {
          _id: broken,
          provisional_scoring: { ...scoring('shadow'), economics_epoch: 0 },
        },
        {
          _id: QUEST,
          provisional_scoring: {
            ...scoring('shadow'),
            window_end_exclusive_at: CLOSED_END,
          },
        },
      ]);
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `quest:${QUEST.toHexString()}:task:t1:referrer:${DECOY.toHexString()}`,
        createdAt: LATE_ARRIVAL,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '97-refresh-late-quest-award',
        { entry: 'refreshPointDerivedProjection', gate: 'late-award' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        97,
        {
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: [QUEST, broken]
            .map((questId) => questId.toHexString())
            .join(','),
        },
      );
    });

    it('98 apply refuses when the stored state moves before its compare-and-swap', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // Step 60 fakes a lost compare-and-swap. Here it is real: a write in
      // the same transaction moves the stored state's hash after the apply
      // read it, so the update that names the read hash matches no row.
      const real = engine.updateState.bind(engine);
      jest
        .spyOn(engine, 'updateState')
        .mockImplementation(async (filter, update, tx) => {
          const statesTbl = pgTable(
            'quest_conversion_score_states',
            ctx.schema,
          );
          await postgresExecutorOf(tx).execute(
            pgSql`UPDATE ${statesTbl} SET source_payload_hash = ${'f'.repeat(64)} WHERE id = ${DECOY_STATE.toHexString()}`,
          );
          return real(filter, update, tx);
        });
      await step(
        '98-apply-state-moved-before-cas',
        { entry: 'applyPreparedInSession', gate: 'state-moved-before-cas' },
        () =>
          applyAfter(
            hash,
            async () => {
              await states.collection.insertOne({
                _id: DECOY_STATE,
                quest_id: QUEST,
                conversion_id: CONVERSION,
                user_id: MEMBER,
                projection_version: 1,
                source_payload_hash: 'c'.repeat(64),
                source_transition_version: 1,
                score_active: true,
                frozen_score: 10,
                epoch: 1,
              });
            },
            { source_transition_version: 2 },
          ),
        98,
      );
    });

    /**
     * Round 4 (#6905 N7): the events after a second rollback, in their
     * writers' shapes. Run 1 applied the transition (the natural event) and
     * its rollback compensated it. Run 2 re-applied it as the generation-1
     * replay, and its rollback compensated that replay: the newest event for
     * the four keys, so the second compensation keeps `replay_generation: 1`
     * and names the replay's key. The count is 2, so the next replay is
     * generation 2. `withGeneration2` adds the replay run 3 wrote.
     */
    async function seedSecondRollback(
      hash: string,
      withGeneration2: boolean,
    ): Promise<void> {
      const prepared = await service.prepare(job(hash));
      if (prepared.outcome !== 'apply') {
        throw new Error(`prepare returned ${prepared.outcome}`);
      }
      const transition = deriveQuestScoreTransition(
        null,
        prepared.score_active,
        prepared.score,
      );
      const natural = appliedEvent(
        '64b1000000000000000000e2',
        prepared,
        transition,
        APPLIED_AT,
      );
      const firstReplay = appliedEvent(
        '64b1000000000000000000e4',
        prepared,
        transition,
        REPLAYED_AT,
        1,
      );
      await events.collection.insertMany([
        natural,
        compensationEvent(
          '64b1000000000000000000e3',
          'compensation-1',
          natural,
          null,
        ),
        firstReplay,
        compensationEvent(
          '64b1000000000000000000e5',
          'compensation-2',
          firstReplay,
          null,
          { run: 2, at: ROLLED_BACK_AGAIN_AT },
        ),
        ...(withGeneration2
          ? [
              appliedEvent(
                '64b1000000000000000000e6',
                prepared,
                transition,
                REPLAYED_AGAIN_AT,
                2,
              ),
            ]
          : []),
      ]);
    }

    it('99 apply writes the generation-2 replay after a second rollback', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // The count is 2 and no generation-2 replay exists, so apply commits
      // and writes it. A count that stops at one, or a generation capped at
      // one, refuses here or collides with the generation-1 key.
      await step(
        '99-apply-second-replay-generation',
        { entry: 'applyPreparedInSession', gate: 'replay-generation-2' },
        () => applyAfter(hash, () => seedSecondRollback(hash, false)),
        99,
      );
    });

    it('100 apply refuses a generation-2 replay event that already exists', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      // The same events plus the generation-2 replay: the existence probe at
      // generation 2 finds it, so apply refuses. A probe that skips
      // generation 2 collides with its key instead.
      await step(
        '100-apply-second-replay-event-already-exists',
        { entry: 'applyPreparedInSession', gate: 'replay-generation-2-exists' },
        () => applyAfter(hash, () => seedSecondRollback(hash, true)),
        100,
      );
    });
  },
);
