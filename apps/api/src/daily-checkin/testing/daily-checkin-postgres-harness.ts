import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ConflictException, type HttpException } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { generatePrismaClient } from 'src/data-access/postgres/generate-prisma-client';
import {
  PostgresTransactionAdapter,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { PointPostgresAdapter } from 'src/point/point.postgres.adapter';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { MongoDailyCheckinMemberAdapter } from '../daily-checkin-member.mongo.adapter';
import type { DailyCheckinPort } from '../daily-checkin.port';
import { DailyCheckinPostgresAdapter } from '../daily-checkin.postgres.adapter';
import { DailyCheckinService } from '../daily-checkin.service';
import { Barrier, BarrierCheckins } from './daily-checkin-mongo-barrier';
import {
  APPROVED_POINTS,
  APPROVED_SCHEDULE_VERSION,
  addDays,
  bangkokNoon,
} from './daily-checkin-mongo-harness';

/**
 * Shared wiring for the Daily Rewards claim on PostgreSQL (#6602 Part 5).
 * The real `DailyCheckinService` is built with the Prisma transaction adapter
 * (`PostgresTransactionAdapter`, #6408 Part 3a) and the Prisma check-in and
 * Point adapters on ONE `pg` pool against the throwaway server of
 * `local-postgres.ts`, with migrations 0002, 0003 and 0004 applied in a schema
 * of its own. The one model the service still reads, `User`, is the real
 * Mongoose model on the real test MongoDB (the Mongo harness's), so only the
 * three ports are swapped.
 */

const API_DIR = path.resolve(__dirname, '../../..');
const MIGRATIONS = [
  '0002_daily_checkins.sql',
  '0003_points.sql',
  '0004_daily_checkin_first_claim_fences.sql',
];

/** The Prisma client the adapters read and delete with outside a transaction. */
export type SidePrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
> & {
  $disconnect(): Promise<void>;
};

export type PostgresSide = {
  server: TestPostgres;
  schema: string;
  /** The one pool: the transaction adapter and every non-transaction read use it. */
  pool: Pool;
  /** A pool of one connection, for the specs' own SQL and for sampling. */
  reads: Pool;
  /** The Prisma client over `pool`. */
  prisma: SidePrisma;
  poolMax: number;
  /** A Prisma client over `pool` (the generated client, loaded at run time). */
  prismaOn(pool: Pool): Promise<SidePrisma>;
  /** A new schema with migrations 0002, 0003 and 0004 applied. */
  freshSchema(label: string): Promise<string>;
  /** Applies one migration file in one transaction, tables created in `schema`. */
  applyMigration(file: string, schema: string): Promise<void>;
  stop(): Promise<void>;
};

let clientGenerated = false;

async function loadPrismaOn(pool: Pool): Promise<SidePrisma> {
  // Once for each worker: the client is git-ignored and made at test time.
  if (!clientGenerated) {
    generatePrismaClient();
    clientGenerated = true;
  }
  // The generated client is loaded at run time, as the contract-run specs do.
  const generated = (await import(
    path.join(API_DIR, 'node_modules', '.generated', 'prisma', 'client.ts')
  )) as {
    PrismaClient: new (options: { adapter: unknown }) => SidePrisma;
  };
  // @prisma/adapter-pg types its pool from its own @types/pg, hence the cast.
  return new generated.PrismaClient({ adapter: new PrismaPg(pool as never) });
}

export async function startPostgresSide(
  poolMax: number,
): Promise<PostgresSide> {
  const server = await startTestPostgres();
  const pool = server.newPool(poolMax);
  const reads = server.newPool(1);
  const prisma = await loadPrismaOn(pool);
  const applyMigration = async (
    file: string,
    schema: string,
  ): Promise<void> => {
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('bad schema name');
    const text = readFileSync(
      path.join(__dirname, '../../data-access/postgres/migrations', file),
      'utf8',
    );
    const client = await reads.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('search_path', $1, true)`, [
        schema,
      ]);
      await client.query(text);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  const freshSchema = async (label: string): Promise<string> => {
    const name = await server.createSchema(label);
    for (const file of MIGRATIONS) await applyMigration(file, name);
    return name;
  };
  const schema = await freshSchema('claim');
  return {
    server,
    schema,
    pool,
    reads,
    prisma,
    poolMax,
    prismaOn: loadPrismaOn,
    freshSchema,
    applyMigration,
    stop: async () => {
      await prisma.$disconnect().catch(() => undefined);
      await server.stop();
    },
  };
}

/** How one `run` call ended. */
export type RunOutcome = {
  /** `fn` runs of this call, the first run included. */
  attempts: number;
  /**
   * `committed`: `fn` returned a value; `noop`: `fn` returned null (the claim
   * found its day already claimed); `duplicate`: ended on `DuplicateKeyError`;
   * `error`: any other error.
   */
  result: 'committed' | 'noop' | 'duplicate' | 'error';
};

/**
 * Wraps a transaction port: counts how many times `fn` ran for each `run`
 * call (the first run included), how each call ended, and how many calls were
 * open at once. Optionally awaits `afterRun` once `run` has committed and
 * before it returns, which is how a spec lets a second claim commit between a
 * claim's commit and its read-back.
 */
export class CountingTransactions extends TransactionPort {
  /** `fn` runs of each `run` call, in the order the calls finished. */
  readonly attemptsPerRun: number[] = [];
  /** How each `run` call ended, in the same order. */
  readonly outcomes: RunOutcome[] = [];
  /**
   * Most `fn` bodies running at the same moment, each inside its own open
   * transaction (a `run` still waiting for a pool connection is not counted).
   */
  peakInFlight = 0;
  private inFlight = 0;

  constructor(
    private readonly inner: TransactionPort,
    private readonly afterRun?: () => Promise<void>,
  ) {
    super();
  }

  /** Forgets everything counted so far (a spec's own warm-up, say). */
  reset(): void {
    this.attemptsPerRun.length = 0;
    this.outcomes.length = 0;
    this.peakInFlight = 0;
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    let attempts = 0;
    let result: RunOutcome['result'] = 'error';
    try {
      const value = await this.inner.run(async (tx) => {
        attempts += 1;
        this.inFlight += 1;
        this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
        try {
          return await fn(tx);
        } finally {
          this.inFlight -= 1;
        }
      });
      result = value === null ? 'noop' : 'committed';
      if (this.afterRun) await this.afterRun();
      return value;
    } catch (error) {
      result = error instanceof DuplicateKeyError ? 'duplicate' : 'error';
      throw error;
    } finally {
      this.attemptsPerRun.push(attempts);
      this.outcomes.push({ attempts, result });
    }
  }
}

/** What a traced pool saw: transactions begun, and errors by SQLSTATE. */
export type PoolTrace = {
  /** `BEGIN` statements Prisma sent to the pool's connections. */
  begins: number;
  /** `SET LOCAL TRANSACTION ISOLATION LEVEL ...` statements the adapter sent. */
  isolationStatements: number;
  /** Of those, how many were sent as another statement. */
  rewrittenIsolations: number;
  /** Rejected statements by SQLSTATE (`none` when the error has no code). */
  errorsByCode: Record<string, number>;
};

/**
 * The statement `PostgresTransactionAdapter` sends after Prisma's `BEGIN`
 * (#6621: `SET LOCAL TRANSACTION ISOLATION LEVEL REPEATABLE READ`). It is the
 * one seam the isolation level can be observed or changed at without editing
 * that file: the wrapper below sees each statement a `pg` client is asked to
 * run, as #6621's own spec does for COMMIT and ROLLBACK.
 */
const ISOLATION_STATEMENT =
  'SET LOCAL TRANSACTION ISOLATION LEVEL REPEATABLE READ';

function textOf(arg: unknown): string {
  if (typeof arg === 'string') return arg.trim();
  if (typeof arg === 'object' && arg !== null) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text.trim();
  }
  return '';
}

const TRACED = new WeakSet<PoolClient>();

/**
 * Patches `pool` IN PLACE (call it before anything is built on the pool):
 * every connection it hands out counts `BEGIN` and the isolation statement,
 * counts rejected statements by SQLSTATE, and, with `rewriteIsolationTo`,
 * sends that text in place of the isolation statement (changing nothing
 * else). The client is the real one, so `release` returns it to the pool.
 */
export function tracePool(pool: Pool, rewriteIsolationTo?: string): PoolTrace {
  const trace: PoolTrace = {
    begins: 0,
    isolationStatements: 0,
    rewrittenIsolations: 0,
    errorsByCode: {},
  };
  const count = (error: unknown): void => {
    const code = (error as { code?: unknown } | null)?.code;
    const key = typeof code === 'string' ? code : 'none';
    trace.errorsByCode[key] = (trace.errorsByCode[key] ?? 0) + 1;
  };
  const patch = (client: PoolClient): void => {
    if (TRACED.has(client)) return;
    TRACED.add(client);
    const query = client.query.bind(client) as (...a: unknown[]) => unknown;
    client.query = ((...args: unknown[]) => {
      const text = textOf(args[0]);
      let sent = args;
      if (text === 'BEGIN') trace.begins += 1;
      if (text === ISOLATION_STATEMENT) {
        trace.isolationStatements += 1;
        if (rewriteIsolationTo !== undefined) {
          trace.rewrittenIsolations += 1;
          sent =
            typeof args[0] === 'string'
              ? [rewriteIsolationTo, ...args.slice(1)]
              : [
                  { ...(args[0] as object), text: rewriteIsolationTo },
                  ...args.slice(1),
                ];
        }
      }
      try {
        return Promise.resolve(query(...sent)).catch((error: unknown) => {
          count(error);
          throw error;
        });
      } catch (error) {
        count(error);
        throw error;
      }
    }) as typeof client.query;
  };
  const connect = pool.connect.bind(pool) as (
    ...a: unknown[]
  ) => Promise<PoolClient>;
  pool.connect = ((...args: unknown[]) => {
    if (typeof args[0] === 'function') return connect(...args);
    return connect().then((client) => {
      patch(client);
      return client;
    });
  }) as typeof pool.connect;
  return trace;
}

export type ClaimSide = {
  service: DailyCheckinService;
  transactions: CountingTransactions;
  checkins: DailyCheckinPostgresAdapter;
  points: PointPostgresAdapter;
  capture: jest.Mock<Promise<undefined>, unknown[]>;
};

export type ClaimSideOptions = {
  /** The schema the adapters read and write; the side's own by default. */
  schema?: string;
  /**
   * The pool the transaction adapter and the adapters' own reads use (the
   * side's by default). The caller owns it and ends it.
   */
  pool?: Pool;
  /** Wraps the check-in rows port the service gets (`checkins` stays bare). */
  wrapCheckins?: (inner: DailyCheckinPort) => DailyCheckinPort;
  afterRun?: () => Promise<void>;
};

/**
 * The real service on PostgreSQL, its `User` model the real Mongoose one.
 * Async: a side on its own pool needs its own Prisma client, loaded at run
 * time.
 */
export async function buildClaimSide(
  side: PostgresSide,
  userModel: unknown,
  options: ClaimSideOptions = {},
): Promise<ClaimSide> {
  const schema = options.schema ?? side.schema;
  const pool = options.pool ?? side.pool;
  const prisma = options.pool ? await side.prismaOn(pool) : side.prisma;
  const checkins = new DailyCheckinPostgresAdapter(prisma, schema);
  const points = new PointPostgresAdapter(prisma, schema);
  const transactions = new CountingTransactions(
    new PostgresTransactionAdapter(pool),
    options.afterRun,
  );
  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const service = new DailyCheckinService(
    options.wrapCheckins ? options.wrapCheckins(checkins) : checkins,
    new MongoDailyCheckinMemberAdapter(userModel as never),
    points,
    transactions,
    { capture } as never,
    { dailyCheckinBoost: async () => null } as never,
  );
  return { service, transactions, checkins, points, capture };
}

/** How many transactions a barrier burst can hold open at once, and why. */
export type ContentionSize = {
  /** The burst size: even, at most 100. */
  n: number;
  maxConnections: number;
  reservedConnections: number;
  /** Client backends already connected when it was read. */
  inUse: number;
};

/**
 * The largest even N (at most 100) that fits the server: `max_connections`
 * less the superuser-reserved ones, less every client backend already
 * connected (the side's own pools and the specs' sampler), less 4 spare.
 */
export async function contentionSize(
  side: PostgresSide,
): Promise<ContentionSize> {
  const { rows } = await side.reads.query(
    `SELECT current_setting('max_connections')::int AS max,
            current_setting('superuser_reserved_connections')::int AS reserved,
            (SELECT count(*)::int FROM pg_stat_activity
              WHERE backend_type = 'client backend') AS in_use`,
  );
  const row = rows[0] as { max: number; reserved: number; in_use: number };
  const fit = Math.min(100, row.max - row.reserved - row.in_use - 4);
  return {
    n: fit - (fit % 2),
    maxConnections: row.max,
    reservedConnections: row.reserved,
    inUse: row.in_use,
  };
}

export type ContendedSide = ClaimSide & {
  barrier: Barrier;
  /** The checks-in port the service got, with its call counts. */
  barrierCheckins: BarrierCheckins;
  trace: PoolTrace;
  /** The pool of N connections every transaction and read of this side uses. */
  pool: Pool;
  /** Ends the side's own pool (its connections count against the server). */
  close(): Promise<void>;
};

/**
 * The real service on a pool of exactly `n` connections (so `n` transactions
 * can be open at once), with a barrier on the in-transaction read and a trace
 * of what the pool's connections sent and failed with. The barrier starts
 * unarmed: a spec may claim once to warm up, then `barrier.arm()` and fire the
 * burst. `wrapCheckins` sits between the barrier and the service.
 */
export async function buildContendedSide(
  side: PostgresSide,
  userModel: unknown,
  n: number,
  options: {
    schema?: string;
    timeoutMs?: number;
    wrapCheckins?: (inner: DailyCheckinPort) => DailyCheckinPort;
  } = {},
): Promise<ContendedSide> {
  const pool = side.server.newPool(n);
  const trace = tracePool(pool);
  const barrier = new Barrier(n, options.timeoutMs ?? 45_000);
  let barrierCheckins!: BarrierCheckins;
  const claims = await buildClaimSide(side, userModel, {
    schema: options.schema,
    pool,
    wrapCheckins: (inner) => {
      const wrapped = options.wrapCheckins
        ? options.wrapCheckins(inner)
        : inner;
      barrierCheckins = new BarrierCheckins(wrapped, barrier);
      return barrierCheckins;
    },
  });
  return {
    ...claims,
    barrier,
    barrierCheckins,
    trace,
    pool,
    close: async () => {
      barrier.disarmTimer();
      await pool.end().catch(() => undefined);
    },
  };
}

/** What the runs of one claim side add up to. */
export type RunSummary = {
  runs: number;
  fnRuns: number;
  /** `fn` runs beyond each call's first: re-runs after 40001 or 40P01. */
  reruns: number;
  maxAttemptsForOneClaim: number;
  committed: number;
  noop: number;
  /** Calls that ended on the duplicate key at their first run. */
  duplicateFirstTry: number;
  /** Calls that were re-run at least once, however they ended. */
  rerunCalls: number;
  other: number;
  peakInFlight: number;
};

export function summariseRuns(transactions: CountingTransactions): RunSummary {
  const outcomes = transactions.outcomes;
  const fnRuns = outcomes.reduce((sum, o) => sum + o.attempts, 0);
  return {
    runs: outcomes.length,
    fnRuns,
    reruns: fnRuns - outcomes.length,
    maxAttemptsForOneClaim: outcomes.reduce(
      (max, o) => Math.max(max, o.attempts),
      0,
    ),
    committed: outcomes.filter((o) => o.result === 'committed').length,
    noop: outcomes.filter((o) => o.result === 'noop').length,
    duplicateFirstTry: outcomes.filter(
      (o) => o.result === 'duplicate' && o.attempts === 1,
    ).length,
    rerunCalls: outcomes.filter((o) => o.attempts > 1).length,
    other: outcomes.filter((o) => o.result === 'error').length,
    peakInFlight: transactions.peakInFlight,
  };
}

/**
 * Every response of one day, in full: exactly one is the grant (`replayed:
 * false`) and every other one is that same object with `replayed: true` and
 * nothing else different. Returns the grant of each day.
 */
export function expectOneGrantPerDay<
  R extends { day_key: string; replayed: boolean },
>(responses: R[], days: string[]): Map<string, R> {
  const grants = new Map<string, R>();
  for (const day of days) {
    const ofDay = responses.filter((r) => r.day_key === day);
    const granted = ofDay.filter((r) => !r.replayed);
    expect({ day, grants: granted.length }).toEqual({ day, grants: 1 });
    for (const response of ofDay) {
      expect({ ...response, replayed: false }).toStrictEqual(granted[0]);
    }
    grants.set(day, granted[0]);
  }
  expect(
    responses.map((r) => r.day_key).filter((d) => !days.includes(d)),
  ).toEqual([]);
  return grants;
}

/** A 409 that names its code, so a code-less 409 fails here and says so. */
export function expectSuperseded(error: unknown): void {
  expect(error).toBeInstanceOf(ConflictException);
  const http = error as HttpException;
  expect(http.getStatus()).toBe(409);
  const body = http.getResponse();
  expect(typeof body === 'object' && body !== null).toBe(true);
  expect(body).toHaveProperty('code');
  expect((body as { code: unknown }).code).toBe('DAILY_CHECKIN_SUPERSEDED');
}

export type SqlCheckin = {
  user_id: string;
  day_key: string;
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  points: number;
  schedule_version: string;
  point_idempotency_key: string;
  next_day_key: string | null;
  created_at: Date | null;
};

export type SqlPoint = {
  user_id: string;
  user_id_kind: string;
  referral_id: string | null;
  point: number;
  conversion_id: number | null;
  type: string;
  action: string;
  idempotency_key: string | null;
  created_at: Date | null;
  updated_at: Date | null;
};

const q = (schema: string, table: string) => `"${schema}".${table}`;

export async function sqlCheckins(
  side: PostgresSide,
  userHex: string,
  schema: string = side.schema,
): Promise<SqlCheckin[]> {
  const result = await side.reads.query(
    `SELECT user_id, day_key, cycle_id, cycle_day, streak_length, points,
            schedule_version, point_idempotency_key, next_day_key, created_at
       FROM ${q(schema, 'daily_checkins')} WHERE user_id = $1
      ORDER BY day_key`,
    [userHex],
  );
  return result.rows as SqlCheckin[];
}

export async function sqlPoints(
  side: PostgresSide,
  userHex: string,
  schema: string = side.schema,
): Promise<SqlPoint[]> {
  const result = await side.reads.query(
    `SELECT user_id, user_id_kind, referral_id, point, conversion_id, type,
            action, idempotency_key, created_at, updated_at
       FROM ${q(schema, 'points')} WHERE user_id = $1
      ORDER BY idempotency_key`,
    [userHex],
  );
  return result.rows as SqlPoint[];
}

export async function sqlCounts(
  side: PostgresSide,
  userHex: string,
  schema: string = side.schema,
): Promise<{ checkins: number; points: number }> {
  const [checkins, points] = await Promise.all([
    side.reads.query(
      `SELECT count(*)::int AS n FROM ${q(schema, 'daily_checkins')} WHERE user_id = $1`,
      [userHex],
    ),
    side.reads.query(
      `SELECT count(*)::int AS n FROM ${q(schema, 'points')} WHERE user_id = $1`,
      [userHex],
    ),
  ]);
  return {
    checkins: (checkins.rows[0] as { n: number }).n,
    points: (points.rows[0] as { n: number }).n,
  };
}

/** The member's fence row `claims`, or null when the member has none. */
export async function sqlFenceClaims(
  side: PostgresSide,
  userHex: string,
  schema: string = side.schema,
): Promise<number | null> {
  const result = await side.reads.query(
    `SELECT claims FROM ${q(schema, 'daily_checkin_first_claim_fences')}
      WHERE user_id = $1`,
    [userHex],
  );
  return result.rows.length === 0
    ? null
    : (result.rows[0] as { claims: number }).claims;
}

/** Rows of an unbroken run, as the Mongo harness's `seedRun` writes them. */
export async function sqlSeedRun(
  side: PostgresSide,
  userHex: string,
  lastDayKey: string,
  cycleDay: number,
  schema: string = side.schema,
): Promise<void> {
  const cycleId = addDays(lastDayKey, -(cycleDay - 1));
  for (let day = 1; day <= cycleDay; day += 1) {
    const dayKey = addDays(cycleId, day - 1);
    await side.reads.query(
      `INSERT INTO ${q(schema, 'daily_checkins')}
         (id, user_id, day_key, cycle_id, cycle_day, streak_length, points,
          schedule_version, point_idempotency_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        new Types.ObjectId().toHexString(),
        userHex,
        dayKey,
        cycleId,
        day,
        day,
        APPROVED_POINTS[day - 1],
        APPROVED_SCHEDULE_VERSION,
        `daily_checkin:${userHex}:${dayKey}`,
        bangkokNoon(dayKey),
      ],
    );
  }
}

/** What a sampler saw while a burst of claims ran. */
export type PoolPressure = {
  /** Most callers ever waiting for a pool connection. */
  peakPoolWaiting: number;
  /** Most backends ever waiting on a lock (wait_event_type = 'Lock'). */
  peakLockWaiters: number;
  samples: number;
};

/**
 * Samples every few milliseconds: how many callers queue on the pool, and how
 * many backends wait on a lock. Uses the side's one-connection `reads` pool, so
 * it never competes with the claims for a connection of their own pool.
 */
export function samplePressure(
  side: PostgresSide,
): () => Promise<PoolPressure> {
  const result: PoolPressure = {
    peakPoolWaiting: 0,
    peakLockWaiters: 0,
    samples: 0,
  };
  let running = true;
  const loop = (async () => {
    while (running) {
      result.peakPoolWaiting = Math.max(
        result.peakPoolWaiting,
        side.pool.waitingCount,
      );
      try {
        const rows = await side.reads.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        result.peakLockWaiters = Math.max(
          result.peakLockWaiters,
          (rows.rows[0] as { n: number }).n,
        );
      } catch {
        // The sampler is evidence only; a failed sample is not a result.
      }
      result.samples += 1;
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
  })();
  return async () => {
    running = false;
    await loop;
    return result;
  };
}

/** The p-th percentile of `values` (nearest rank). */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}
