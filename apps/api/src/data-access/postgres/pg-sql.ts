import { randomInt } from 'node:crypto';

import type { Pool, PoolClient, QueryResult } from 'pg';

import { DuplicateKeyError } from '../duplicate-key.error';
import { TransactionPort, type TransactionToken } from '../transaction.port';
import { assertSchemaName } from './apply-migration';
import { isRetryableTransactionError, sqlStateOf } from './transaction-retry';

const UNIQUE_VIOLATION = '23505';
const DEFAULT_MAX_ATTEMPTS = 10;
const DEFAULT_LOCK_TIMEOUT = '6s';
const DEFAULT_ROLLBACK_BOUND_MS = 3_000;
/**
 * How long past its statement timeout a statement of a pooled run may go
 * unanswered before the client gives up on the connection (#9046 review).
 * The server cancels a statement at its `statement_timeout` and answers at
 * once, so a statement still unanswered after this grace has a connection
 * that stopped replying, which `statement_timeout` cannot end.
 */
const DEFAULT_CLIENT_DEADLINE_GRACE_MS = 5_000;
const BACKOFF_INITIAL_MS = 5;
const BACKOFF_GROWTH = 1.5;
const BACKOFF_MAX_MS = 500;

const ENDED = 'the Postgres transaction has ended';
const NOT_OURS = 'not a direct PostgreSQL transaction token';

export type PgIsolationLevel =
  'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface CompiledSql {
  readonly text: string;
  readonly values: unknown[];
}

/**
 * Trusted raw SQL identifier or keyword fragment. Construct only via
 * {@link pgRaw} or {@link pgTable}; never pass untrusted strings.
 */
export class PgRawSql {
  constructor(readonly sqlText: string) {}
}

/**
 * Safe raw SQL helper for static identifiers, table names, or SQL keywords.
 */
export function pgRaw(sqlText: string): PgRawSql {
  return new PgRawSql(sqlText);
}

/**
 * Validated table identifier (`"schema"."table"` or `"table"`). Both parts
 * must match `^[a-z_][a-z0-9_]*$` via {@link assertSchemaName}.
 */
export function pgTable(tableName: string, schema?: string): PgRawSql {
  assertSchemaName(tableName);
  if (schema !== undefined) {
    assertSchemaName(schema);
    return new PgRawSql(`"${schema}"."${tableName}"`);
  }
  return new PgRawSql(`"${tableName}"`);
}

function appendFragment(
  frag: PgSqlFragment,
  parts: string[],
  outValues: unknown[],
): void {
  const { strings, values } = frag;
  for (let i = 0; i < strings.length; i++) {
    parts.push(strings[i]);
    if (i < values.length) {
      const value = values[i];
      if (value instanceof PgRawSql) {
        parts.push(value.sqlText);
      } else if (value instanceof PgSqlFragment) {
        appendFragment(value, parts, outValues);
      } else {
        outValues.push(value);
        parts.push(`$${outValues.length}`);
      }
    }
  }
}

/** Parameterized SQL fragment built by {@link pgSql} or {@link pgJoin}. */
export class PgSqlFragment {
  constructor(
    readonly strings: readonly string[],
    readonly values: readonly unknown[],
  ) {}

  compile(): CompiledSql {
    const parts: string[] = [];
    const values: unknown[] = [];
    appendFragment(this, parts, values);
    return { text: parts.join(''), values };
  }
}

/**
 * Tagged template literal for parameterized PostgreSQL queries.
 * All interpolated values become `$1, $2, ...` parameters unless wrapped in
 * {@link PgRawSql} or nested {@link PgSqlFragment}.
 */
export function pgSql(
  strings: TemplateStringsArray,
  ...values: unknown[]
): PgSqlFragment {
  return new PgSqlFragment(strings, values);
}

/** Joins SQL fragments with a static separator. */
export function pgJoin(
  fragments: readonly PgSqlFragment[],
  separator: string,
): PgSqlFragment {
  if (fragments.length === 0) {
    return new PgSqlFragment([''], []);
  }
  const strings: string[] = [''];
  for (let i = 1; i < fragments.length; i++) {
    strings.push(separator);
  }
  strings.push('');
  return new PgSqlFragment(strings, fragments);
}

/** Minimal query executor backed directly by a `pg` Pool or PoolClient. */
export interface PgQueryExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    stmt: PgSqlFragment,
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    stmt: PgSqlFragment,
  ): Promise<T | null>;
  execute(stmt: PgSqlFragment): Promise<number>;
}

export interface PgPoolTransactionOptions {
  readonly lockTimeout?: string;
  readonly statementTimeoutMs?: number;
}

/** Query executor that also runs pool-backed transactions with optional local timeouts. */
export interface PgPoolExecutor extends PgQueryExecutor {
  runWithStatementTimeout<T>(
    timeoutValue: string,
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T>;
  runInPoolTransaction<T>(
    fn: (tx: PgQueryExecutor) => Promise<T>,
    options?: PgPoolTransactionOptions,
  ): Promise<T>;
}

type PgQueryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** Accepted target for single-statement direct `pg` adapters. */
export type PgConnection = PgQueryExecutor | PgQueryable;

/** Accepted target for direct `pg` adapters needing transaction-local timeouts. */
export type PgPoolConnection = PgPoolExecutor | Pick<Pool, 'query' | 'connect'>;

const STORE_ERRORS = new WeakSet<object>();

function markStoreError(error: unknown): unknown {
  if (typeof error === 'object' && error !== null) {
    STORE_ERRORS.add(error);
  }
  return error;
}

function isStoreError(error: unknown): boolean {
  if (error instanceof DuplicateKeyError) return true;
  if (typeof error === 'object' && error !== null && STORE_ERRORS.has(error)) {
    return true;
  }
  return sqlStateOf(error) !== undefined;
}

/** Wraps a `pg` Pool or PoolClient into a {@link PgQueryExecutor}. */
export function wrapPgExecutor(target: PgQueryable): PgQueryExecutor {
  const run = async <T extends Record<string, unknown>>(
    stmt: PgSqlFragment,
  ): Promise<QueryResult<T>> => {
    const { text, values } = stmt.compile();
    try {
      return await (
        target.query as <R extends Record<string, unknown>>(
          sqlText: string,
          params: unknown[],
        ) => Promise<QueryResult<R>>
      )<T>(text, values);
    } catch (error) {
      throw markStoreError(error);
    }
  };

  return {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T[]> {
      const res = await run<T>(stmt);
      return res.rows;
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T | null> {
      const res = await run<T>(stmt);
      return res.rows[0] ?? null;
    },
    async execute(stmt: PgSqlFragment): Promise<number> {
      const res = await run(stmt);
      return res.rowCount ?? 0;
    },
  };
}

function isPgQueryExecutor(
  connection: PgConnection,
): connection is PgQueryExecutor {
  return (
    typeof connection === 'object' &&
    connection !== null &&
    'queryOne' in connection &&
    'execute' in connection &&
    typeof connection.queryOne === 'function' &&
    typeof connection.execute === 'function'
  );
}

function isPgPoolExecutor(
  connection: PgPoolConnection,
): connection is PgPoolExecutor {
  return (
    typeof connection === 'object' &&
    connection !== null &&
    'runWithStatementTimeout' in connection &&
    typeof connection.runWithStatementTimeout === 'function' &&
    'runInPoolTransaction' in connection &&
    typeof connection.runInPoolTransaction === 'function'
  );
}

/** Normalizes a `pg` Pool, PoolClient, or executor into a {@link PgQueryExecutor}. */
export function toPgExecutor(connection: PgConnection): PgQueryExecutor {
  return isPgQueryExecutor(connection)
    ? connection
    : wrapPgExecutor(connection);
}

async function boundedRollback(
  client: Pick<PoolClient, 'query'>,
  rollbackTimeoutMs: number,
): Promise<Error | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race<Error | undefined>([
      client.query('ROLLBACK').then(
        () => undefined,
        (err: unknown) =>
          err instanceof Error ? err : new Error('rollback failed'),
      ),
      new Promise<Error>((resolve) => {
        timer = setTimeout(
          () => resolve(new Error('rollback timeout')),
          rollbackTimeoutMs,
        );
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A pooled run gave up on a statement its database never answered, and
 * destroyed the connection so its pool slot returns (#9046 review). The run
 * sends nothing after that statement. When the statement was the run's
 * `COMMIT`, the outcome is unknown: the database may have committed before
 * the connection stopped answering. Before its `COMMIT`, the transaction
 * never committed, and the database rolls it back when the connection goes.
 * As after any lost connection, a caller that retries the run relies on its
 * idempotency keys to write nothing twice.
 */
export class PgClientDeadlineError extends Error {
  override readonly name = 'PgClientDeadlineError';

  constructor() {
    super('the database did not answer a statement within its deadline');
  }
}

/**
 * Each unit of a `statement_timeout`: its milliseconds, and those of the
 * next smaller unit, to which PostgreSQL first rounds a value given in it
 * (`convert_to_base_unit`: `0.009min` is 540 ms, rounded to 1 s).
 */
const TIMEOUT_UNIT_MS: Readonly<
  Record<string, readonly [ms: number, nextMs?: number]>
> = {
  us: [0.001],
  ms: [1, 0.001],
  s: [1_000, 1],
  min: [60_000, 1_000],
  h: [3_600_000, 60_000],
  d: [86_400_000, 3_600_000],
};

/** The longest `statement_timeout` PostgreSQL takes (an int, in ms). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/** The longest delay a Node.js timer holds: a longer one fires after 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** C's `rint` as PostgreSQL uses it: to the nearest integer, a tie to the even one. */
function rint(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction !== 0.5) return fraction < 0.5 ? floor : floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * The milliseconds a `statement_timeout` setting names, as PostgreSQL 19
 * reads it: a bare number is milliseconds, unit names are case-sensitive
 * (PostgreSQL refuses `3S`), and a fraction rounds to the next smaller unit,
 * then to a whole millisecond, a tie to the even one, so `0.1` and `500us`
 * turn the timeout off and `1.5ms` sets 2 ms. A number counts as its text,
 * which is what the run sends. Undefined for a value it does not read this
 * way or refuses as too large, and then the run gets no client-side
 * deadline. Zero means no timeout.
 */
export function statementTimeoutMsOf(
  value: string | number | undefined,
): number | undefined {
  if (typeof value === 'number') return statementTimeoutMsOf(String(value));
  if (typeof value !== 'string') return undefined;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?\s*$/.exec(value);
  if (!match) return undefined;
  let ms = Number(match[1]);
  const unit = match[2] === undefined ? undefined : TIMEOUT_UNIT_MS[match[2]];
  if (unit !== undefined) {
    const [unitMs, nextMs] = unit;
    ms *= unitMs;
    if (nextMs !== undefined) ms = rint(ms / nextMs) * nextMs;
  }
  ms = rint(ms);
  return ms <= MAX_STATEMENT_TIMEOUT_MS ? ms : undefined;
}

/**
 * The pool's own `statement_timeout` in milliseconds, when it sets one, as
 * pg sends it: nothing for a falsy setting, and otherwise
 * `String(parseInt(setting, 10))`, so a pool's `0.5` turns the timeout off
 * and its `1.9` sets 1 ms.
 */
function poolStatementTimeoutMs(pool: object): number | undefined {
  const configured = (pool as { options?: { statement_timeout?: unknown } })
    .options?.statement_timeout;
  if (!configured) return undefined;
  const ms = statementTimeoutMsOf(String(parseInt(String(configured), 10)));
  return ms !== undefined && ms > 0 ? ms : undefined;
}

/**
 * How long one statement of a pooled run may go unanswered: the longest
 * statement timeout the run allows (its own, or the pool's when that is
 * longer) plus the grace, at most the longest delay a timer holds.
 * Undefined, so no client-side deadline, when the run turns the timeout off
 * (a value PostgreSQL reads as `0`), names one that does not parse, or
 * neither sets one.
 */
function clientDeadlineMs(
  pool: object,
  runTimeout: string | number | undefined,
  graceMs: number,
): number | undefined {
  const poolMs = poolStatementTimeoutMs(pool);
  let longest = poolMs;
  if (runTimeout !== undefined) {
    const runMs = statementTimeoutMsOf(runTimeout);
    if (runMs === undefined || runMs === 0) return undefined;
    longest = Math.max(runMs, poolMs ?? 0);
  }
  return longest === undefined
    ? undefined
    : Math.min(longest + graceMs, MAX_TIMER_DELAY_MS);
}

/**
 * A pooled run's client, with a client-side deadline on every statement
 * (#9046 review). `statement_timeout` is the server's: a connection that
 * stops replying never delivers it, and its statement would hold the pooled
 * client, and its slot, until the operating system reports the socket
 * dead. When a statement passes `deadlineMs` unanswered, the client is
 * released with an error, which makes the pool destroy the connection and
 * free the slot at once; the statement and every later one reject with
 * `PgClientDeadlineError`. A connection runs one statement at a time, so
 * statements sent together go to the client one after another, and each
 * deadline starts when its statement is handed over: one waiting its turn
 * does not use up its deadline. Without a deadline the client is used as
 * it is. `release` releases the client once, whichever comes first.
 */
function runClient(client: PoolClient, deadlineMs: number | undefined) {
  let expired: PgClientDeadlineError | undefined;
  let released = false;
  const release = (error?: Error) => {
    if (released) return;
    released = true;
    if (error) client.release(error);
    else client.release();
  };
  if (deadlineMs === undefined) {
    return {
      client: client as Pick<PoolClient, 'query'>,
      expired: () => false,
      release,
    };
  }
  /** The last statement handed over; it never rejects. */
  let previous: Promise<unknown> = Promise.resolve();
  const send = async (args: unknown[]) => {
    if (expired) throw expired;
    const sent = (
      client.query as unknown as (...queryArgs: unknown[]) => Promise<unknown>
    )(...args);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired ??= new PgClientDeadlineError();
        release(expired);
        reject(expired);
      }, deadlineMs);
    });
    try {
      // The race keeps a handler on `sent`: its rejection once the
      // connection is destroyed is not unhandled.
      return await Promise.race([sent, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
  const query = ((...args: unknown[]) => {
    const answer = previous.then(() => send(args));
    previous = answer.catch(() => undefined);
    return answer;
  }) as unknown as PoolClient['query'];
  return {
    client: { query } as Pick<PoolClient, 'query'>,
    expired: () => expired !== undefined,
    release,
  };
}

async function runPoolTransaction<T>(
  pool: Pick<Pool, 'connect'>,
  rollbackTimeoutMs: number,
  fn: (tx: PgQueryExecutor) => Promise<T>,
  timeouts: {
    readonly lockTimeout?: string;
    readonly statementTimeout?: string;
  },
  clientDeadlineGraceMs: number,
): Promise<T> {
  const run = runClient(
    await pool.connect(),
    clientDeadlineMs(pool, timeouts.statementTimeout, clientDeadlineGraceMs),
  );
  const { client } = run;
  let begun = false;
  let releaseError: Error | undefined;
  try {
    await client.query('BEGIN');
    begun = true;
    if (timeouts.lockTimeout !== undefined) {
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        timeouts.lockTimeout,
      ]);
    }
    if (timeouts.statementTimeout !== undefined) {
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        timeouts.statementTimeout,
      ]);
    }
    const result = await fn(wrapPgExecutor(client));
    await client.query('COMMIT');
    begun = false;
    return result;
  } catch (error) {
    // A connection past its deadline is already destroyed: no rollback.
    if (begun && !run.expired()) {
      releaseError = await boundedRollback(client, rollbackTimeoutMs);
    }
    throw error;
  } finally {
    run.release(releaseError);
  }
}

/** Wraps a `pg` Pool into a {@link PgPoolExecutor} supporting local timeouts and transactions. */
export function wrapPgPool(
  pool: Pick<Pool, 'query' | 'connect'>,
  options: {
    readonly rollbackTimeoutMs?: number;
    readonly clientDeadlineGraceMs?: number;
  } = {},
): PgPoolExecutor {
  const rollbackTimeoutMs =
    options.rollbackTimeoutMs ?? DEFAULT_ROLLBACK_BOUND_MS;
  const graceMs =
    options.clientDeadlineGraceMs ?? DEFAULT_CLIENT_DEADLINE_GRACE_MS;
  const executor = wrapPgExecutor(pool);

  return {
    query: executor.query,
    queryOne: executor.queryOne,
    execute: executor.execute,
    runWithStatementTimeout<T>(
      timeoutValue: string,
      fn: (tx: PgQueryExecutor) => Promise<T>,
    ): Promise<T> {
      return runPoolTransaction(
        pool,
        rollbackTimeoutMs,
        fn,
        { statementTimeout: timeoutValue },
        graceMs,
      );
    },
    runInPoolTransaction<T>(
      fn: (tx: PgQueryExecutor) => Promise<T>,
      txOptions?: PgPoolTransactionOptions,
    ): Promise<T> {
      return runPoolTransaction(
        pool,
        rollbackTimeoutMs,
        fn,
        {
          lockTimeout: txOptions?.lockTimeout,
          statementTimeout:
            txOptions?.statementTimeoutMs !== undefined
              ? String(txOptions.statementTimeoutMs)
              : undefined,
        },
        graceMs,
      );
    },
  };
}

/** Normalizes a `pg` Pool or {@link PgPoolExecutor} into a {@link PgPoolExecutor}. */
export function toPgPoolExecutor(connection: PgPoolConnection): PgPoolExecutor {
  return isPgPoolExecutor(connection) ? connection : wrapPgPool(connection);
}

/** True when `error` is a PostgreSQL unique constraint violation (`23505`). */
export function isPgUniqueViolation(error: unknown): boolean {
  return sqlStateOf(error) === UNIQUE_VIOLATION;
}

interface LiveDirectTx {
  readonly executor: PgQueryExecutor;
  readonly state: { closed: boolean };
}

const LIVE = new WeakMap<TransactionToken, LiveDirectTx>();
const POISONED = new WeakMap<TransactionToken, DuplicateKeyError>();
const CLOSED = new WeakSet<TransactionToken>();

class DirectPgTransactionToken implements TransactionToken {
  readonly kind = 'transaction-token' as const;
}

/**
 * Returns the transaction-bound {@link PgQueryExecutor} for an active
 * {@link TransactionToken} created by {@link DirectPgTransactionAdapter}.
 */
export function pgDirectExecutorOf(tx: TransactionToken): PgQueryExecutor {
  const poisoned = POISONED.get(tx);
  if (poisoned) throw poisoned;
  if (CLOSED.has(tx)) throw new Error(ENDED);
  const live = LIVE.get(tx);
  if (!live) throw new Error(NOT_OURS);
  if (live.state.closed) throw new Error(ENDED);
  return live.executor;
}

/**
 * Marks `tx` as poisoned by a unique violation inside the transaction and
 * returns the {@link DuplicateKeyError} to throw.
 */
export function pgDirectDuplicateIn(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const existing = POISONED.get(tx);
  if (existing) return existing;
  const err = new DuplicateKeyError(undefined, { cause });
  POISONED.set(tx, err);
  return err;
}

export interface DirectPgTransactionOptions {
  readonly isolationLevel?: PgIsolationLevel;
  readonly lockTimeout?: string;
  readonly statementTimeoutMs?: number;
  readonly maxAttempts?: number;
  readonly rollbackTimeoutMs?: number;
  /** Past the run's statement timeout, before the client gives up (default 5 s). */
  readonly clientDeadlineGraceMs?: number;
}

function backoffDelayMs(attempt: number): number {
  const cap = Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_INITIAL_MS * Math.pow(BACKOFF_GROWTH, attempt - 1),
  );
  return randomInt(1, Math.max(2, Math.floor(cap) + 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Direct-`pg` {@link TransactionPort} implementation without Prisma.
 *
 * Opens a transaction on a dedicated `PoolClient` in a single `BEGIN` statement
 * (preserving `ISOLATION LEVEL` over both pooled and direct endpoints), applies
 * transaction-local `lock_timeout` (and optional `statement_timeout`), poisons
 * the token on unique violations, destroys connections whose `ROLLBACK` fails
 * or times out, and retries `40001`/`40P01` up to `maxAttempts`. A statement
 * the database leaves unanswered past the run's statement timeout plus a
 * grace destroys the connection too, so its pool slot returns
 * (`PgClientDeadlineError`, never retried).
 */
export class DirectPgTransactionAdapter extends TransactionPort {
  private readonly isolationLevel: PgIsolationLevel;
  private readonly lockTimeout: string;
  private readonly statementTimeoutMs: number | undefined;
  private readonly maxAttempts: number;
  private readonly rollbackTimeoutMs: number;
  private readonly clientDeadlineGraceMs: number;

  constructor(
    private readonly pool: Pick<Pool, 'connect'>,
    options: DirectPgTransactionOptions = {},
  ) {
    super();
    this.isolationLevel = options.isolationLevel ?? 'READ COMMITTED';
    this.lockTimeout = options.lockTimeout ?? DEFAULT_LOCK_TIMEOUT;
    this.statementTimeoutMs = options.statementTimeoutMs;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.rollbackTimeoutMs =
      options.rollbackTimeoutMs ?? DEFAULT_ROLLBACK_BOUND_MS;
    this.clientDeadlineGraceMs =
      options.clientDeadlineGraceMs ?? DEFAULT_CLIENT_DEADLINE_GRACE_MS;
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        return await this.runOnce(fn);
      } catch (error) {
        if (attempt < this.maxAttempts && isRetryableTransactionError(error)) {
          await sleep(backoffDelayMs(attempt));
          continue;
        }
        throw error;
      }
    }
    throw new Error('exhausted transaction retry attempts');
  }

  private async runOnce<T>(
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    const run = runClient(
      await this.pool.connect(),
      clientDeadlineMs(
        this.pool,
        this.statementTimeoutMs,
        this.clientDeadlineGraceMs,
      ),
    );
    const { client } = run;
    const state = { closed: false };
    const token = new DirectPgTransactionToken();
    const rawExecutor = wrapPgExecutor(client);
    const guardedExecutor: PgQueryExecutor = {
      query: async <
        R extends Record<string, unknown> = Record<string, unknown>,
      >(
        stmt: PgSqlFragment,
      ) => {
        const p = POISONED.get(token);
        if (p) throw p;
        if (state.closed) throw new Error(ENDED);
        return rawExecutor.query<R>(stmt);
      },
      queryOne: async <
        R extends Record<string, unknown> = Record<string, unknown>,
      >(
        stmt: PgSqlFragment,
      ) => {
        const p = POISONED.get(token);
        if (p) throw p;
        if (state.closed) throw new Error(ENDED);
        return rawExecutor.queryOne<R>(stmt);
      },
      execute: async (stmt: PgSqlFragment) => {
        const p = POISONED.get(token);
        if (p) throw p;
        if (state.closed) throw new Error(ENDED);
        return rawExecutor.execute(stmt);
      },
    };

    LIVE.set(token, { executor: guardedExecutor, state });

    let begun = false;
    let releaseError: Error | undefined;

    try {
      const beginSql =
        this.isolationLevel === 'READ COMMITTED'
          ? 'BEGIN'
          : `BEGIN ISOLATION LEVEL ${this.isolationLevel}`;
      await client.query(beginSql);
      begun = true;

      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        this.lockTimeout,
      ]);
      if (this.statementTimeoutMs !== undefined) {
        await client.query("SELECT set_config('statement_timeout', $1, true)", [
          String(this.statementTimeoutMs),
        ]);
      }

      const result = await fn(token);
      state.closed = true;

      const poisoned = POISONED.get(token);
      if (poisoned) {
        throw poisoned;
      }

      await client.query('COMMIT');
      begun = false;
      return result;
    } catch (error) {
      state.closed = true;
      // A connection past its deadline is already destroyed: no rollback.
      if (begun && !run.expired()) {
        releaseError = await boundedRollback(client, this.rollbackTimeoutMs);
      }
      const poisoned = POISONED.get(token);
      if (poisoned && isStoreError(error)) {
        throw poisoned;
      }
      if (isPgUniqueViolation(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    } finally {
      CLOSED.add(token);
      LIVE.delete(token);
      run.release(releaseError);
    }
  }
}
