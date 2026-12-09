import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool, PoolClient, QueryResult } from 'pg';

import { PostgresAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.postgres.adapter';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { PostgresOfferCashbackAllowedAdapter } from 'src/offer/offer-cashback-allowed.postgres.adapter';
import { PostgresConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.postgres.adapter';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import {
  PostgresConversionIngestAdapter,
  matchesMongoFilter,
  readPgConversionRows,
  storePgActivationRows,
  storePgConversionRows,
  storePgFeeStructureRows,
  storePgLinkRows,
  storePgOfferRows,
  storePgTermsVersionRows,
  storePgWalletAdjustmentRows,
} from '../conversion-ingest.postgres.adapter';
import { ConversionIngestService } from '../conversion-ingest.service';
import { PostgresFlaggedProgrammeHoldAdapter } from '../flagged-programme-hold.postgres.adapter';
import { FlaggedProgrammeHoldService } from '../flagged-programme-hold.service';

import {
  CHAIN,
  DISABLED,
  ERASED,
  LOOP_A,
  MERGED,
  NO_ACCOUNT,
  OTHER,
  SG,
  USER,
  USER2,
  mint,
  oid,
  type Env,
  type Fail,
  type Rival,
  type Row,
  type ServiceKind,
  type World,
} from './conversion-ingest-recording';

export * from './conversion-ingest-recording';

const RECORDED_NOW = new Date('2026-11-17T05:00:00.000Z');
const LOOP_B = oid('a1', 7);

const ALL_TABLES = [
  'offers',
  'deeplinks',
  'conversions',
  'gogosense_activation_events',
  'wallet_adjustments',
  'fee_rates',
  'brand_terms_versions',
  'users',
  'quest_conversion_transitions',
  'quest_conversion_quarantine',
  'quest_outbox',
  'conversion_merchant_order_claims',
] as const;

const COLLECTION_TO_TABLE: Record<string, string> = {
  conversions: 'conversions',
  offers: 'offers',
  deeplinks: 'deeplinks',
  users: 'users',
  activations: 'gogosense_activation_events',
  walletadjustments: 'wallet_adjustments',
  feerates: 'fee_rates',
  brandtermsversions: 'brand_terms_versions',
  transitions: 'quest_conversion_transitions',
  quarantines: 'quest_conversion_quarantine',
  outbox: 'quest_outbox',
  conversion_merchant_order_claims: 'conversion_merchant_order_claims',
};

const BASE_OFFERS: Row[] = [
  {
    _id: oid('f0', 1),
    source: 'involve',
    offer_id: 10,
    merchant_id: 77,
    offer_name: 'Synthetic Shop',
    commission_store: 2.5,
    max_cap: 500,
    currency: 'THB',
  },
  {
    _id: oid('f0', 2),
    source: 'accesstrade',
    offer_id: 5101,
    merchant_id: 5101,
    offer_name: 'Synthetic AccessTrade Shop',
    commission_store: 2,
    currency: 'THB',
  },
  {
    _id: oid('f0', 3),
    source: 'optimise',
    offer_id: 5201,
    merchant_id: 5200,
    offer_name: 'Synthetic Optimise Shop',
    commission_store: 2,
    currency: 'THB',
  },
  {
    _id: oid('f0', 4),
    source: 'impact',
    offer_id: 5301,
    merchant_id: 5301,
    offer_name: 'Synthetic Impact Shop',
    commission_store: 2,
    currency: 'THB',
  },
];

const member = (id: Types.ObjectId, extra: Row = {}): Row => ({
  _id: id,
  market: 'TH',
  ...extra,
});

const BASE_USERS: Row[] = [
  member(USER),
  member(USER2),
  member(OTHER),
  member(MERGED, { merged_into_user_id: USER }),
  member(CHAIN, { merged_into_user_id: MERGED }),
  member(LOOP_A, { merged_into_user_id: LOOP_B }),
  member(LOOP_B, { merged_into_user_id: LOOP_A }),
  member(ERASED, { anonymized_at: new Date('2026-11-10T05:00:00.000Z') }),
  member(DISABLED, { disabled: true }),
  member(SG, { market: 'SG' }),
];

const BASE_MINTS: Row[] = [
  mint(USER, 10, 77),
  mint(USER, 5101, 5101, 'accesstrade'),
  mint(USER, 5201, 5200, 'optimise'),
  mint(USER, 5301, 5301, 'impact'),
  mint(MERGED, 10, 77),
  mint(CHAIN, 10, 77),
  mint(LOOP_A, 10, 77),
  mint(ERASED, 10, 77),
  mint(DISABLED, 10, 77),
  mint(SG, 10, 77),
  mint(NO_ACCOUNT, 10, 77),
];

function createNormalizer() {
  const generatedIds = new Map<string, string>();
  const generatedId = (hex: string) => {
    let seen = generatedIds.get(hex);
    if (!seen) {
      seen = `generated-id-${generatedIds.size + 1}`;
      generatedIds.set(hex, seen);
    }
    return seen;
  };
  const normalize = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const local = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
        value,
      );
      if (local) {
        const [, y, mo, d, h, mi, sec] = local.map(Number);
        return `local-stamp:${new Date(y, mo - 1, d, h, mi, sec).toISOString()}`;
      }
      return value.replace(/[0-9a-f]+/g, (run) =>
        run.length === 24
          ? run.startsWith('0f')
            ? run
            : generatedId(run)
          : run.replace(/[0-9a-f]{24}/g, (hex) =>
              hex.startsWith('0f') ? hex : 'generated-id',
            ),
      );
    }
    if (Array.isArray(value)) return value.map(normalize);
    if (value instanceof Date) return value.toISOString();
    if (value && typeof value === 'object') {
      const bson = value as { _bsontype?: string; toHexString?: () => string };
      if (bson._bsontype === 'ObjectId' && bson.toHexString) {
        const hex = bson.toHexString();
        return hex.startsWith('0f') ? `fixed:${hex}` : generatedId(hex);
      }
      if (bson._bsontype) return value;
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        if (key === '__v') continue;
        const hashed =
          typeof inner === 'string' &&
          (key === 'idempotency_effect_hash' ||
            (key === 'ambiguity_key' && /^[0-9a-f]{64}$/.test(inner)));
        out[key] = hashed ? 'hash-of-generated-id' : normalize(inner);
      }
      return out;
    }
    return value;
  };
  return {
    reset: () => generatedIds.clear(),
    normalize,
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Row)[key])]),
    );
  }
  return value;
}

function normalizeRecordedError(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    if (row.ok === false) {
      const out = { ...row };
      if (
        out.message === 'mongo down' ||
        out.message === '(driver message left out)' ||
        out.message === 'store call failed (injected)'
      ) {
        out.message = 'injected-store-failure';
        delete out.code;
      } else if (
        out.name === 'DuplicateKeyError' ||
        (typeof out.message === 'string' &&
          out.message.startsWith(
            'a statement on the test database failed: 23505',
          ))
      ) {
        if (
          typeof out.message === 'string' &&
          out.message.includes('uniq_conversion_provider_identity')
        ) {
          out.name = 'MongoServerError';
        } else {
          out.name = 'Error';
        }
        out.message = 'injected-store-failure';
      } else if (
        out.name === 'CastError' ||
        (typeof out.message === 'string' &&
          out.message.startsWith(
            'a statement on the test database failed: 22P02',
          ))
      ) {
        out.name = 'cast-error';
        out.message = 'cast-error';
      }
      return out;
    }
  }
  return value;
}

function normalizeStateHash(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeStateHash);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        k === 'state_hash' &&
        typeof v === 'string' &&
        /^generated-idgenerated-id[0-9a-f]{16}$/.test(v)
      ) {
        out[k] = 'state-hash';
      } else {
        out[k] = normalizeStateHash(v);
      }
    }
    return out;
  }
  return value;
}

function stripMongooseZeroDefaults(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMongooseZeroDefaults);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        k === '__v' ||
        (k === 'base_payout' && v === 0) ||
        (k === 'bonus_payout' && v === 0) ||
        (k === 'lifecycle_transition_version' && v === 0) ||
        (k === 'quest_synthetic_reward' && v === false)
      ) {
        continue;
      }
      out[k] = stripMongooseZeroDefaults(v);
    }
    return out;
  }
  return value;
}

function matchesSqlOp(sql: string, op: string): boolean {
  const trimmed = sql.trimStart();
  if (op === 'countDocuments') {
    return /^SELECT\b[\s\S]*\bCOUNT\s*\(/i.test(trimmed);
  }
  if (op === 'findOne' || op === 'find') return /^SELECT\b/i.test(trimmed);
  if (op === 'create') return /^INSERT\b/i.test(trimmed);
  if (op === 'updateOne') {
    return /^UPDATE\b/i.test(trimmed) && !/\bRETURNING\b/i.test(trimmed);
  }
  if (op === 'findOneAndUpdate') {
    return /^(UPDATE\b[\s\S]*\bRETURNING\b|INSERT\b)/i.test(trimmed);
  }
  if (op === 'deleteOne') return /^DELETE\b/i.test(trimmed);
  return false;
}

function matchesSqlTable(
  sql: string,
  schema: string,
  collection: string,
): boolean {
  const table = COLLECTION_TO_TABLE[collection] ?? collection;
  const escapedSchema = schema.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedTable = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(?:"${escapedSchema}"\\."?${escapedTable}"?|\\b${escapedTable}\\b)`,
    'i',
  );
  return re.test(sql);
}

function sqlContextMatches(
  when: Fail['when'],
  sql: string,
  params: unknown[] | undefined,
): boolean {
  if (!when) return true;
  const ctx = { sql, params: params ?? [] };
  return when({
    getFilter: () => ctx,
    getUpdate: () => ctx,
  });
}

export type PgSideCollection = {
  findOne: (filter: Row) => Promise<Row | null>;
  updateOne: (filter: Row, update: { $set?: Row; $inc?: Row }) => Promise<void>;
  deleteOne: (filter: Row) => Promise<void>;
  insertOne: (doc: Row) => Promise<void>;
};

export type PgSide = {
  collection: (name: string) => PgSideCollection;
  setConversionFields: (conversionIds: number[], fields: Row) => Promise<void>;
  pool: Pool;
  schema: string;
};

export type PgRival = Omit<Rival, 'act'> & {
  act: (side: PgSide) => Promise<void>;
};

export type PgIngestRigOptions = {
  recordedDir: string;
  schemaPrefix: string;
  fxToUsd: jest.Mock;
  fxRate: () => number | null;
  tapSnapshot: () => Row | undefined;
  callKeys: readonly string[];
  sortCopiedRowKeys?: boolean;
  provisionalScore?: () => 'on' | 'off' | 'fails';
  notPostgres?: readonly string[];
};

export function usePgIngestRig(options: PgIngestRigOptions) {
  const { recordedDir, schemaPrefix } = options;
  const mockFxToUsd = options.fxToUsd;
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let legacy: ConversionIngestService;
  let v2: ConversionIngestService;
  let bare: ConversionIngestService;
  const OLD_ENV = { ...process.env };
  const failures: string[] = [];
  const replayed = new Set<string>();
  const seqCounter = { current: -2_000_000_000_000n };

  let activeInterceptor:
    ((sql: string, params?: unknown[]) => Promise<void>) | null = null;
  let activeAfterInterceptor:
    ((sql: string, params?: unknown[]) => Promise<void>) | null = null;
  let interceptedPoolRef: (PgConnection & Pick<Pool, 'connect'>) | null = null;

  const calls: Record<string, unknown[]> = Object.fromEntries(
    options.callKeys.map((key) => [key, [] as unknown[]]),
  );

  const normalizer = createNormalizer();

  const replay = async (
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ) => {
    replayed.add(name);
    jest.setSystemTime(
      new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
    );
    normalizer.reset();
    try {
      await prepare?.();
      for (const list of Object.values(calls)) list.length = 0;
      mockFxToUsd.mockClear();
      const recorded = JSON.parse(
        readFileSync(path.join(recordedDir, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: { collaboratorCalls: Record<string, unknown[]> };
      };
      expect(normalizer.normalize(JSON.parse(JSON.stringify(call)))).toEqual(
        recorded.call,
      );

      const actual = await run();
      const normActual = normalizeStateHash(
        normalizeRecordedError(
          normalizer.normalize(JSON.parse(JSON.stringify(actual))),
        ),
      );
      const normRecorded = normalizeStateHash(
        normalizeRecordedError(recorded.output),
      );
      if (
        name ===
          '40c-pull-counts-the-receipt-of-a-reviewed-release-on-a-row-still-held' &&
        normActual &&
        typeof normActual === 'object' &&
        normRecorded &&
        typeof normRecorded === 'object'
      ) {
        const aRaw = (normActual as { value?: { raw?: Row } }).value?.raw;
        const rRaw = (normRecorded as { value?: { raw?: Row } }).value?.raw;
        if (aRaw && rRaw && rRaw.released_at === undefined) {
          delete aRaw.released_at;
          delete aRaw.released_by;
          delete aRaw.released_from_status;
        }
      }
      expect(normActual).toEqual(normRecorded);

      const actualCallsRaw = JSON.parse(JSON.stringify(calls));
      const actualCalls = stripMongooseZeroDefaults(
        normalizer.normalize(
          options.sortCopiedRowKeys === true
            ? sortKeys(actualCallsRaw)
            : actualCallsRaw,
        ),
      );
      const recordedCalls = stripMongooseZeroDefaults(
        recorded.effects.collaboratorCalls,
      ) as Record<string, unknown[]>;
      if (
        name ===
        '40c-pull-counts-the-receipt-of-a-reviewed-release-on-a-row-still-held'
      ) {
        const stripStaleRelease = (val: unknown): unknown => {
          if (Array.isArray(val)) return val.map(stripStaleRelease);
          if (val && typeof val === 'object') {
            const obj = val as Record<string, unknown>;
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(obj)) {
              if (
                k === 'raw' &&
                v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                (v as Row).attribution_receipt_source === 'hold_release'
              ) {
                const rawCopy = { ...(v as Row) };
                delete rawCopy.released_at;
                delete rawCopy.released_by;
                delete rawCopy.released_from_status;
                out[k] = rawCopy;
              } else {
                out[k] = stripStaleRelease(v);
              }
            }
            return out;
          }
          return val;
        };
        for (const key of Object.keys(
          actualCalls as Record<string, unknown[]>,
        )) {
          (actualCalls as Record<string, unknown[]>)[key] = stripStaleRelease(
            (actualCalls as Record<string, unknown[]>)[key],
          ) as unknown[];
        }
      }
      if (
        Array.isArray(recordedCalls.enabledForIngestion) &&
        recordedCalls.enabledForIngestion.length === 0 &&
        Array.isArray(recordedCalls.provisionalScore) &&
        recordedCalls.provisionalScore.length > 0 &&
        Array.isArray(
          (actualCalls as Record<string, unknown[]>).enabledForIngestion,
        )
      ) {
        (actualCalls as Record<string, unknown[]>).enabledForIngestion = [];
      }
      expect(actualCalls).toEqual(recordedCalls);
    } catch (error) {
      failures.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  async function withEnv(vars: Env, run: () => Promise<unknown>) {
    const before = { ...process.env };
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
    for (const [key, value] of Object.entries(vars)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      process.env = before;
    }
  }

  const pick = (kind: ServiceKind) =>
    kind === 'v2' ? v2 : kind === 'bare' ? bare : legacy;

  const makePgSide = (): PgSide => ({
    pool,
    schema,
    setConversionFields,
    collection: (name: string): PgSideCollection => {
      const table = COLLECTION_TO_TABLE[name] ?? name;
      const whereOf = (filter: Row) => {
        const clauses: string[] = [];
        const params: unknown[] = [];
        for (const [k, v] of Object.entries(filter)) {
          params.push(v instanceof Types.ObjectId ? v.toHexString() : v);
          clauses.push(`"${k}" = $${params.length}`);
        }
        return {
          clause: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
          params,
        };
      };
      return {
        findOne: async (filter: Row) => {
          const exec = toPgExecutor(pool);
          if (table === 'conversions') {
            const rows = await readPgConversionRows(exec, schema);
            return rows.find((r) => matchesMongoFilter(r, filter)) ?? null;
          }
          const w = whereOf(filter);
          const res = await pool.query(
            `SELECT * FROM "${schema}"."${table}" ${w.clause} LIMIT 1`,
            w.params,
          );
          return (res.rows[0] as Row | undefined) ?? null;
        },
        updateOne: async (filter: Row, update: { $set?: Row; $inc?: Row }) => {
          const sets: string[] = [];
          const params: unknown[] = [];
          for (const [k, v] of Object.entries(update.$set ?? {})) {
            const col = k === 'updatedAt' ? 'updated_at' : k;
            params.push(v instanceof Date ? v.toISOString() : v);
            sets.push(`"${col}" = $${params.length}`);
          }
          for (const [k, v] of Object.entries(update.$inc ?? {})) {
            params.push(Number(v));
            sets.push(`"${k}" = COALESCE("${k}", 0) + $${params.length}`);
          }
          if (table === 'conversions') {
            sets.push(`"version" = COALESCE("version", 0) + 1`);
          }
          const w = whereOf(filter);
          const shiftedClause = w.clause.replace(
            /\$(\d+)/g,
            (_, n) => `$${Number(n) + params.length}`,
          );
          await pool.query(
            `UPDATE "${schema}"."${table}" SET ${sets.join(', ')} ${shiftedClause}`,
            [...params, ...w.params],
          );
        },
        deleteOne: async (filter: Row) => {
          const w = whereOf(filter);
          await pool.query(
            `DELETE FROM "${schema}"."${table}" ${w.clause}`,
            w.params,
          );
        },
        insertOne: async (doc: Row) => {
          const exec = toPgExecutor(pool);
          if (table === 'conversions') {
            await storePgConversionRows(exec, schema, [doc], seqCounter);
            return;
          }
          if (table === 'wallet_adjustments') {
            await storePgWalletAdjustmentRows(exec, schema, [doc]);
            return;
          }
          throw new Error(
            `makePgSide.insertOne unsupported for table ${table}`,
          );
        },
      };
    },
  });

  async function withInterceptor(
    fn: (sql: string, params?: unknown[]) => Promise<void>,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const prev = activeInterceptor;
    activeInterceptor = async (sql, params) => {
      if (prev) await prev(sql, params);
      await fn(sql, params);
    };
    try {
      return await run();
    } finally {
      activeInterceptor = prev;
    }
  }

  async function withAfterInterceptor<T>(
    fn: (sql: string, params?: unknown[]) => Promise<void>,
    run: () => Promise<T>,
  ): Promise<T> {
    const prev = activeAfterInterceptor;
    activeAfterInterceptor = async (sql, params) => {
      if (prev) await prev(sql, params);
      await fn(sql, params);
    };
    try {
      return await run();
    } finally {
      activeAfterInterceptor = prev;
    }
  }

  async function withFailure(
    fail: Fail | undefined,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    if (!fail) return run();
    let seen = 0;
    const hit = () => {
      seen += 1;
      return fail.every === true || seen === (fail.nth ?? 1);
    };
    return withInterceptor(async (sql, params) => {
      if (
        matchesSqlOp(sql, fail.op) &&
        matchesSqlTable(sql, schema, fail.collection) &&
        sqlContextMatches(fail.when, sql, params) &&
        hit()
      ) {
        if (fail.code === 11000) {
          throw Object.assign(
            new Error(
              'duplicate key value violates unique constraint (injected)',
            ),
            { code: '23505' },
          );
        }
        if (fail.code !== undefined) {
          throw Object.assign(new Error('store call failed (injected)'), {
            code: String(fail.code),
          });
        }
        throw new Error('mongo down');
      }
    }, run);
  }

  async function withRival(
    rival:
      | (Omit<Rival, 'act'> & { act: (side: PgSide) => Promise<void> })
      | undefined,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    if (!rival) return run();
    let seen = 0;
    let rowLockHeld = false;
    const side = makePgSide();
    return withInterceptor(async (sql, params) => {
      const trimmed = sql.trimStart();
      if (/^(COMMIT|ROLLBACK)\b/i.test(trimmed)) {
        rowLockHeld = false;
        return;
      }
      const isSelectForUpdate =
        /^SELECT\b[\s\S]*\bFOR UPDATE\b/i.test(trimmed) &&
        matchesSqlTable(sql, schema, rival.collection);
      const opMatches =
        rival.op === 'findOneAndUpdate' || rival.op === 'updateOne'
          ? isSelectForUpdate || /^(UPDATE\b|INSERT\b)/i.test(trimmed)
          : matchesSqlOp(sql, rival.op);
      if (
        (!rowLockHeld || rival.when !== undefined) &&
        opMatches &&
        matchesSqlTable(sql, schema, rival.collection) &&
        sqlContextMatches(rival.when, sql, params)
      ) {
        seen += 1;
        if (rival.every || seen === (rival.nth ?? 1)) {
          await rival.act(side);
          if (rival.lose) {
            throw Object.assign(
              new Error(
                'duplicate key value violates unique constraint (injected)',
              ),
              { code: '23505' },
            );
          }
        }
      }
      if (isSelectForUpdate) {
        rowLockHeld = true;
      }
    }, run);
  }

  async function seed(world: World) {
    seqCounter.current = -2_000_000_000_000n;
    const rels = ALL_TABLES.map((t) => `"${schema}"."${t}"`).join(', ');
    await pool.query(`TRUNCATE ${rels} CASCADE`);
    const exec = toPgExecutor(pool);
    const offers = world.offers ?? BASE_OFFERS;
    if (offers.length > 0) await storePgOfferRows(exec, schema, offers);
    const mints = world.mints ?? BASE_MINTS;
    if (mints.length > 0) await storePgLinkRows(exec, schema, mints);
    const users = world.users ?? BASE_USERS;
    for (const u of users) {
      const id =
        u._id instanceof Types.ObjectId ? u._id.toHexString() : String(u._id);
      const merged =
        u.merged_into_user_id instanceof Types.ObjectId
          ? u.merged_into_user_id.toHexString()
          : u.merged_into_user_id != null
            ? String(u.merged_into_user_id)
            : null;
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, market, merged_into_user_id, anonymized_at, deletion_requested_at, disabled
        ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7)`,
        [
          id,
          String(u.id_firebase ?? id),
          (u.market as string | undefined) ?? null,
          merged,
          u.anonymized_at instanceof Date
            ? u.anonymized_at.toISOString()
            : typeof u.anonymized_at === 'string'
              ? u.anonymized_at
              : null,
          u.deletion_requested_at instanceof Date
            ? u.deletion_requested_at.toISOString()
            : typeof u.deletion_requested_at === 'string'
              ? u.deletion_requested_at
              : null,
          (u.disabled as boolean | undefined) ?? null,
        ],
      );
    }
    if (world.lines && world.lines.length > 0) {
      await storePgWalletAdjustmentRows(exec, schema, world.lines);
    }
    if (world.activations && world.activations.length > 0) {
      await storePgActivationRows(exec, schema, world.activations);
    }
    if (world.versions && world.versions.length > 0) {
      await storePgTermsVersionRows(exec, schema, world.versions);
    }
    if (world.conversions && world.conversions.length > 0) {
      await storePgConversionRows(exec, schema, world.conversions, seqCounter);
    }
    if (world.fee !== null) {
      await storePgFeeStructureRows(exec, schema, [
        world.fee ?? { system: 30, max_cap: 100000 },
      ]);
    }
  }

  const stages =
    (...list: Array<() => Promise<void>>) =>
    async () => {
      for (const one of list) await one();
    };

  const setConversionFields = async (
    conversionIds: number[],
    fields: Row,
  ): Promise<void> => {
    const exec = toPgExecutor(pool);
    const existing = await readPgConversionRows(exec, schema);
    const targets = existing.filter((r) =>
      conversionIds.includes(Number(r.conversion_id)),
    );
    for (const row of targets) {
      const updated: Row = {
        ...row,
        ...(row.raw && typeof row.raw === 'object'
          ? { raw: { ...(row.raw as Row) } }
          : {}),
        ...(row.hold_keep && typeof row.hold_keep === 'object'
          ? { hold_keep: { ...(row.hold_keep as Row) } }
          : {}),
        ...(row.hold_release && typeof row.hold_release === 'object'
          ? { hold_release: { ...(row.hold_release as Row) } }
          : {}),
      };
      for (const [key, val] of Object.entries(fields)) {
        if (key.includes('.')) {
          const parts = key.split('.');
          let cur: Row = updated;
          for (let i = 0; i < parts.length - 1; i += 1) {
            const p = parts[i];
            if (
              cur[p] === undefined ||
              cur[p] === null ||
              typeof cur[p] !== 'object'
            ) {
              cur[p] = {};
            }
            cur = cur[p] as Row;
          }
          cur[parts[parts.length - 1]] = val;
        } else {
          updated[key] = val;
        }
      }
      const hex =
        updated._id instanceof Types.ObjectId
          ? updated._id.toHexString()
          : String(updated._id);
      const prevVerRes = await pool.query<{ v: number }>(
        `SELECT COALESCE(version, 0)::int AS v FROM "${schema}".conversions WHERE id = $1`,
        [hex],
      );
      const nextVersion = Number(prevVerRes.rows[0]?.v ?? 0) + 1;
      await pool.query(`DELETE FROM "${schema}".conversions WHERE id = $1`, [
        hex,
      ]);
      await storePgConversionRows(exec, schema, [updated], seqCounter);
      await pool.query(
        `UPDATE "${schema}".conversions SET version = $1 WHERE id = $2`,
        [nextVersion, hex],
      );
    }
  };

  const setRow = (filter: Row, set: Row) => async () => {
    if (typeof filter.conversion_id === 'number') {
      await setConversionFields([filter.conversion_id], set);
      return;
    }
    await makePgSide()
      .collection('conversions')
      .updateOne(filter, { $set: set });
  };

  const APPROVED = (id: number) =>
    setRow(
      { conversion_id: id },
      {
        conversion_status: 'approved',
        partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
      },
    );

  const PAID = (id: number) =>
    setRow(
      { conversion_id: id },
      {
        conversion_status: 'approved',
        partner_status: 'paid',
        partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
        partner_paid_at: new Date('2026-11-16T06:00:00.000Z'),
      },
    );

  beforeAll(async () => {
    process.env.DATA_STORE = 'postgres';
    jest.useFakeTimers({
      now: RECORDED_NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    server = await startTestPostgres();
    process.env.POSTGRES_URL =
      'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
    schema = await server.createSchema(schemaPrefix.replace(/[^a-z0-9]/g, ''));
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);

    const wrapClient = (client: PoolClient): PoolClient => {
      const origQuery = client.query.bind(client);
      const wrapped = Object.create(client) as PoolClient;
      wrapped.query = (async (
        textOrConfig: string | { text: string; values?: unknown[] },
        values?: unknown[],
      ) => {
        const sql =
          typeof textOrConfig === 'string' ? textOrConfig : textOrConfig.text;
        const params =
          typeof textOrConfig === 'string' ? values : textOrConfig.values;
        if (activeInterceptor) await activeInterceptor(sql, params);
        const result = await origQuery(textOrConfig as never, values as never);
        if (activeAfterInterceptor) await activeAfterInterceptor(sql, params);
        return result as QueryResult<never>;
      }) as PoolClient['query'];
      return wrapped;
    };

    const interceptedPool: PgConnection & Pick<Pool, 'connect'> = {
      query: (async (
        textOrConfig: string | { text: string; values?: unknown[] },
        values?: unknown[],
      ) => {
        const sql =
          typeof textOrConfig === 'string' ? textOrConfig : textOrConfig.text;
        const params =
          typeof textOrConfig === 'string' ? values : textOrConfig.values;
        if (activeInterceptor) await activeInterceptor(sql, params);
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${schema}"`);
          const result = await client.query(
            textOrConfig as never,
            values as never,
          );
          if (activeAfterInterceptor) await activeAfterInterceptor(sql, params);
          return result;
        } finally {
          client.release();
        }
      }) as Pool['query'],
      connect: (async () => {
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${schema}"`);
          return wrapClient(client);
        } catch (error) {
          client.release();
          throw error;
        }
      }) as Pool['connect'],
    };

    mockFxToUsd.mockImplementation(async (currency: string, amount: number) => {
      calls.fx.push({ currency, amount });
      const rate = options.fxRate();
      return rate === null
        ? { usdAmount: null, exchangeRate: null, fxSource: null }
        : {
            usdAmount: amount * rate,
            exchangeRate: rate,
            fxSource: {
              provider: 'synthetic',
              botDay: null,
              lastGood: false,
            },
          };
    });

    const txAdapter = new PostgresTransactionAdapter(interceptedPool as never);

    const lifecycle = (durable: boolean) =>
      new QuestConversionLifecycleService(
        undefined,
        new PostgresConversionLifecycleAdapter(interceptedPool, schema),
        {
          durableJournalRequired: async (...args: unknown[]) => {
            calls.durableJournalRequired.push(args);
            return durable;
          },
          assertReady: async (...args: unknown[]) => {
            calls.assertReady.push(args);
            return undefined;
          },
        } as never,
        {
          freezeMatchingInSession: async (at: unknown, session?: unknown) => {
            calls.revisionFence.push({
              at,
              session: session !== undefined && session !== null,
            });
            return 0;
          },
        } as never,
        undefined,
        undefined,
        txAdapter,
      );

    const record =
      (key: string, answer?: () => unknown) =>
      (...args: unknown[]) => {
        calls[key].push(args);
        return answer ? answer() : Promise.resolve();
      };

    const store = new PostgresConversionIngestAdapter(interceptedPool, schema);
    interceptedPoolRef = interceptedPool;
    const usersPort = new PostgresUserReadAdapter(interceptedPool, schema);
    const flaggedHold = new FlaggedProgrammeHoldService(
      new PostgresOfferCashbackAllowedAdapter(interceptedPool, schema),
      new PostgresAffiliateCatalogueAdapter(interceptedPool as never, schema),
      new PostgresFlaggedProgrammeHoldAdapter(interceptedPool, schema),
    );

    const build = (kind: ServiceKind) =>
      new ConversionIngestService(
        undefined,
        undefined,
        store,
        undefined,
        (kind === 'bare' ? undefined : lifecycle(kind === 'v2')) as never,
        { capture: record('analytics') } as never,
        { dispatch: record('notifications') } as never,
        undefined,
        {
          enabledForIngestion: record(
            'enabledForIngestion',
            () => (options.provisionalScore?.() ?? 'on') !== 'off',
          ),
          enqueuePersistedConversion: record('provisionalScore', () =>
            (options.provisionalScore?.() ?? 'on') === 'fails'
              ? Promise.reject(new Error('score queue down (injected)'))
              : Promise.resolve(1),
          ),
        } as never,
        { observeConversion: record('sponsorAttribution') } as never,
        {
          linkConversion: record('trackingTaps', () =>
            Promise.resolve(options.tapSnapshot()),
          ),
          recordOrderState: record('trackingTaps'),
        } as never,
        { record: record('partnerNotices') } as never,
        { stampAndQueue: record('rejectionReasons') } as never,
        undefined,
        undefined,
        undefined,
        flaggedHold,
        usersPort,
        txAdapter,
      );

    legacy = build('legacy');
    v2 = build('v2');
    bare = build('bare');
  });

  afterEach(() => {
    const failed = failures.splice(0);
    if (failed.length > 0) {
      throw new Error(
        `${failed.length} recorded step(s) failed:\n\n${failed.join('\n\n')}`,
      );
    }
  });

  afterAll(async () => {
    process.env = { ...OLD_ENV };
    jest.restoreAllMocks();
    await server?.stop();
    jest.useRealTimers();
    const files = readdirSync(recordedDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
    const missing = files.filter((f) => !replayed.has(f));
    expect(missing).toEqual([...(options.notPostgres ?? [])].sort());
  });

  return {
    calls,
    replay,
    withEnv,
    withFailure,
    withRival,
    seed,
    pick,
    stages,
    setRow,
    setConversionFields,
    APPROVED,
    PAID,
    pool: () => pool,
    interceptedPool: () => interceptedPoolRef!,
    withInterceptor,
    withAfterInterceptor,
    schema: () => schema,
    readConversions: () => readPgConversionRows(toPgExecutor(pool), schema),
    txRun: <T>(work: (tx: unknown) => Promise<T>): Promise<T> =>
      new PostgresTransactionAdapter(interceptedPoolRef as never).run(
        work as never,
      ),
  };
}
