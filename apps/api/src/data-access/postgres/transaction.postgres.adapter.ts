import { AsyncLocalStorage } from 'node:async_hooks';
import { randomInt } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import path from 'node:path';
import { inspect } from 'node:util';

import {
  types as pgTypes,
  type Pool,
  type PoolClient,
  type QueryResult,
} from 'pg';

import { DuplicateKeyError } from '../duplicate-key.error';
import { TransactionPort, type TransactionToken } from '../transaction.port';
import {
  PgRawSql,
  PgSqlFragment,
  pgDirectExecutorOf,
  type PgQueryExecutor,
} from './pg-sql';
import { isRetryableTransactionError, sqlStateOf } from './transaction-retry';

/**
 * How many times `run` executes `fn`, the first included. A transaction that
 * keeps conflicting then reaches the caller with the database's own error,
 * instead of holding a connection. Ten attempts, with the MongoDB driver's
 * backoff, wait about 0.6 s at the longest.
 */
export const MAX_ATTEMPTS = 10;
/** First backoff wait is at most 5 ms, then 1.5 times that, and never over 500 ms. */
const BACKOFF_INITIAL_MS = 5;
const BACKOFF_GROWTH = 1.5;
const BACKOFF_MAX_MS = 500;

/**
 * Transaction wait and duration bounds, passed on every run. Neither cancels
 * a statement that is already waiting on a lock: `lock_timeout` does, and it
 * is shorter than `TRANSACTION_TIMEOUT_MS`.
 *
 * `TRANSACTION_MAX_WAIT_MS` covers taking a connection and `BEGIN`. 5 s stays
 * under the pool's 15 s connection timeout while allowing a cold connect.
 * `run` does not retry a connection-acquisition timeout: nothing has started.
 */
export const TRANSACTION_MAX_WAIT_MS = 5_000;
export const TRANSACTION_TIMEOUT_MS = 12_000;

/**
 * Server-side lock wait, set inside every transaction with
 * `set_config(..., true)`, the local form of `SET LOCAL`. Shorter than
 * `TRANSACTION_TIMEOUT_MS`, so a blocked statement ends on the server before
 * the transaction timer expires. Longer than the shared contract's 2 s
 * coordination, so that wait is not cut off.
 */
export const LOCK_TIMEOUT = '6s';

/** A ROLLBACK that never answers is abandoned after this, and the connection destroyed. */
export const ROLLBACK_BOUND_MS = 3_000;

const UNIQUE_VIOLATION = '23505';
const PRISMA_UNIQUE = 'P2002';
const TIMESTAMP_OID = 1114;
const ENDED = 'the Postgres transaction has ended';
const NOT_OURS = 'not a PostgreSQL transaction token';
const ROLLED_BACK_AT_COMMIT =
  'the Postgres transaction was not committed (the server answered COMMIT with ROLLBACK)';
/**
 * The name of the setting that decides whether PostgreSQL reads a backslash
 * in a plain string as an escape. The text guard reads strings as it does
 * when the setting is on. A whole name in any case, as PostgreSQL matches
 * setting names: `app.standard_conforming_strings` and
 * `standard_conforming_strings_seen` are other settings.
 */
const STRING_READING = /(?<![\w.])standard_conforming_strings(?!\w)/i;

/**
 * Structural SQL query input accepted by {@link PostgresTransactionClient}.
 * Compatible with both `pg-sql.ts` fragments and legacy Prisma `Sql` objects
 * without importing `@prisma/client`.
 */
export interface SqlQueryInput {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
  readonly text?: string;
}

/**
 * The generated client's entry file (the `output` of prisma/schema.prisma), kept
 * as a pure path helper for `generated-client-file.spec.ts` while legacy
 * Prisma specs remain.
 */
export function generatedClientFile(loadedFrom: string): string {
  return path.join(
    __dirname,
    '../../../node_modules/.generated/prisma',
    `client${path.extname(loadedFrom)}`,
  );
}

/**
 * Legacy raw-query client interface retained as a direct-`pg` compatibility
 * shim for founder-locked adapters (e.g. `apps/api/src/point/`).
 */
export interface PostgresTransactionClient {
  $executeRaw(
    query: TemplateStringsArray | SqlQueryInput,
    ...values: unknown[]
  ): Promise<number>;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray | SqlQueryInput,
    ...values: unknown[]
  ): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $transaction<T>(
    fn: (tx: PostgresTransactionClient) => Promise<T>,
    options: { maxWait: number; timeout: number },
  ): Promise<T>;
}

interface AttemptStore {
  reject(error: unknown): void;
  /** Set once `fn` and `RESET ALL` have settled and `COMMIT` is next. */
  fnSettled: boolean;
  /**
   * True while what the server reports is `fn`'s: from just before `fn` runs
   * until `RESET ALL` completes, or until `fn` throws.
   */
  watching: boolean;
  /** The first report showing `fn` ended, started or nested a transaction. */
  control: string | undefined;
}

interface Live {
  readonly client: PostgresTransactionClient;
  readonly executor: PgQueryExecutor;
  readonly state: { closed: boolean };
}

const HANDLES = new WeakMap<Pool, Promise<PostgresTransactionClient>>();
/** Per pg connection: the attempt its two report listeners serve now. */
const WATCHES = new WeakMap<
  EventEmitter,
  { store: AttemptStore | undefined }
>();
const attemptStore = new AsyncLocalStorage<AttemptStore>();

/**
 * Every command tag PostgreSQL gives a statement that ends, starts or nests a
 * transaction. `END` reports COMMIT, and `ABORT` and `ROLLBACK TO` report
 * ROLLBACK.
 */
const TRANSACTION_CONTROL_TAGS = new Set([
  'BEGIN',
  'START TRANSACTION',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'PREPARE TRANSACTION',
  'COMMIT PREPARED',
  'ROLLBACK PREPARED',
]);

/**
 * The client and executor of each live token. A token holds no readable
 * client, so `postgresClientOf` / `postgresExecutorOf` is the only way to it.
 * A token is live only while its run of `fn` has not settled.
 */
const LIVE = new WeakMap<TransactionToken, Live>();

/**
 * The duplicate that ended each poisoned token's transaction. Postgres aborts
 * the transaction on one, so a poisoned token refuses every further use with
 * the duplicate, and `run` still rejects if `fn` swallowed it and returned.
 */
const POISONED = new WeakMap<TransactionToken, DuplicateKeyError>();

class PostgresTransactionToken implements TransactionToken {
  readonly kind = 'transaction-token' as const;
}

function backoffMs(failedRuns: number): number {
  const cap = Math.min(
    BACKOFF_INITIAL_MS * BACKOFF_GROWTH ** failedRuns,
    BACKOFF_MAX_MS,
  );
  return randomInt(0, Math.floor(cap) + 1);
}

/**
 * Turns the statement-text guard off. A test uses this so a callback can send
 * transaction control or a session setting, and the backstops in
 * `PostgresTransactionAdapter` are the only checks left.
 */
let textGuardEnabled = true;
export function setPostgresTransactionTextGuardForTests(
  enabled: boolean,
): void {
  textGuardEnabled = enabled;
}

function isSqlFragmentLike(value: unknown): value is SqlQueryInput {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { strings?: unknown }).strings) &&
    Array.isArray((value as { values?: unknown }).values)
  );
}

function appendSqlFragment(
  strings: readonly string[],
  rawValues: readonly unknown[],
  parts: string[],
  outValues: unknown[],
): void {
  for (let i = 0; i < strings.length; i += 1) {
    parts.push(strings[i]);
    if (i < rawValues.length) {
      const value = rawValues[i];
      if (value instanceof PgRawSql) {
        parts.push(value.sqlText);
      } else if (value instanceof PgSqlFragment) {
        const compiled = value.compile();
        if (compiled.values.length === 0) {
          parts.push(compiled.text);
        } else {
          appendSqlFragment(value.strings, value.values, parts, outValues);
        }
      } else if (isSqlFragmentLike(value)) {
        appendSqlFragment(value.strings, value.values, parts, outValues);
      } else {
        outValues.push(value);
        parts.push(`$${outValues.length}`);
      }
    }
  }
}

function compileRawCall(
  query: TemplateStringsArray | SqlQueryInput,
  values: readonly unknown[],
): { text: string; values: unknown[] } {
  if (Array.isArray(query)) {
    const parts: string[] = [];
    const outValues: unknown[] = [];
    appendSqlFragment(query as readonly string[], values, parts, outValues);
    return { text: parts.join(''), values: outValues };
  }
  if (query instanceof PgSqlFragment) {
    return query.compile();
  }
  if (isSqlFragmentLike(query)) {
    if (typeof query.text === 'string') {
      return { text: query.text, values: [...query.values] };
    }
    const parts: string[] = [];
    const outValues: unknown[] = [];
    appendSqlFragment(query.strings, query.values, parts, outValues);
    return { text: parts.join(''), values: outValues };
  }
  throw new TypeError('invalid SQL query argument');
}

/**
 * Per-query type parser override for `PostgresTransactionClient` shims:
 * `timestamp without time zone` (OID 1114, produced by `AT TIME ZONE 'UTC'`
 * in founder-locked `PointPostgresAdapter`) is parsed as UTC instead of local
 * time, matching `@prisma/adapter-pg`.
 */
const defaultTimestampParser = pgTypes.getTypeParser(TIMESTAMP_OID);

function parseUtcTimestamp(value: string): Date {
  const normalized = value.includes(' ')
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const ms = Date.parse(normalized);
  if (!Number.isNaN(ms)) {
    return new Date(ms);
  }
  return defaultTimestampParser(value) as Date;
}

const UTC_TIMESTAMP_TYPES = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === TIMESTAMP_OID && format !== 'binary') {
      return parseUtcTimestamp;
    }
    return pgTypes.getTypeParser(oid, format);
  },
};

/**
 * Attaches Prisma-compatible `meta.driverAdapterError.cause` onto `pg` errors
 * raised through the {@link PostgresTransactionClient} shim so founder-locked
 * `PointPostgresAdapter` specs inspecting `driverMessageOf` / `uniqueViolationName`
 * continue working unmodified without importing Prisma.
 */
function attachCompatDriverMeta(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const record = error as {
    code?: unknown;
    message?: unknown;
    constraint?: unknown;
    meta?: { driverAdapterError?: unknown };
  };
  if (record.meta?.driverAdapterError !== undefined) return error;
  const code = typeof record.code === 'string' ? record.code : undefined;
  const constraint =
    typeof record.constraint === 'string' ? record.constraint : undefined;
  const rawMessage = typeof record.message === 'string' ? record.message : '';
  const message =
    constraint && !rawMessage.includes(`constraint ${constraint}`)
      ? `${rawMessage} (constraint ${constraint})`
      : rawMessage;
  if (code === undefined && constraint === undefined) return error;
  const cause: Record<string, unknown> = {
    ...(code !== undefined ? { originalCode: code } : {}),
    message,
    ...(constraint !== undefined ? { constraint: { index: constraint } } : {}),
  };
  try {
    Object.defineProperty(record, 'meta', {
      value: { driverAdapterError: { cause } },
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // Non-extensible error object; caller still reads `.code` / `.constraint`.
  }
  return error;
}

const CONTROL_WORDS = new Set([
  'BEGIN',
  'START',
  'COMMIT',
  'END',
  'ROLLBACK',
  'ABORT',
  'SAVEPOINT',
  'RELEASE',
]);

/** Where a `--` comment ends: at a newline or a carriage return. */
function lineCommentEnd(sql: string, start: number): number {
  let i = start + 2;
  while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i += 1;
  return i;
}

/**
 * Where a block comment ends. PostgreSQL nests block comments: one opened
 * inside another must close first.
 */
function blockCommentEnd(sql: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    if (sql.startsWith('/*', i)) {
      depth += 1;
      i += 2;
      continue;
    }
    if (sql.startsWith('*/', i)) {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    i += 1;
  }
  return i;
}

function skipWhitespaceAndComments(sql: string, index: number): number {
  let i = index;
  while (i < sql.length) {
    const c = sql[i];
    // PostgreSQL's whitespace, vertical tab included.
    if (
      c === ' ' ||
      c === '\t' ||
      c === '\n' ||
      c === '\r' ||
      c === '\f' ||
      c === '\v'
    ) {
      i += 1;
      continue;
    }
    if (sql.startsWith('--', i)) {
      i = lineCommentEnd(sql, i);
      continue;
    }
    if (sql.startsWith('/*', i)) {
      i = blockCommentEnd(sql, i);
      continue;
    }
    break;
  }
  return i;
}

function readWord(
  sql: string,
  index: number,
): { word: string; next: number } | null {
  if (!/[A-Za-z_]/.test(sql[index] ?? '')) return null;
  let i = index + 1;
  while (i < sql.length && /[A-Za-z0-9_$]/.test(sql[i] ?? '')) i += 1;
  return { word: sql.slice(index, i), next: i };
}

function dollarDelimiter(sql: string, index: number): string | null {
  if (sql[index] !== '$') return null;
  let i = index + 1;
  while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i] ?? '')) i += 1;
  if (sql[i] !== '$') return null;
  return sql.slice(index, i + 1);
}

function skipQuoted(sql: string, index: number, quote: string): number {
  let i = index + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function skipEscapeString(sql: string, quoteIndex: number): number {
  let i = quoteIndex + 1;
  while (i < sql.length) {
    if (sql[i] === '\\') {
      i += 2;
      continue;
    }
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function skipUntilArgEnd(sql: string, index: number): number {
  let i = index;
  let depth = 0;
  while (i < sql.length) {
    const c = sql[i];
    if ((c === ',' || c === ')') && depth === 0) return i;
    if (c === "'" || c === '"') {
      i = skipQuoted(sql, i, c);
      continue;
    }
    if ((c === 'E' || c === 'e') && sql[i + 1] === "'") {
      i = skipEscapeString(sql, i + 1);
      continue;
    }
    if (c === '$') {
      const delim = dollarDelimiter(sql, i);
      if (delim) {
        const end = sql.indexOf(delim, i + delim.length);
        i = end === -1 ? sql.length : end + delim.length;
        continue;
      }
    }
    if (sql.startsWith('--', i) || sql.startsWith('/*', i)) {
      i = skipWhitespaceAndComments(sql, i);
      continue;
    }
    if (c === '(') {
      depth += 1;
      i += 1;
      continue;
    }
    if (c === ')') {
      depth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return i;
}

function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      i = lineCommentEnd(sql, i);
      out += ' ';
      continue;
    }
    if (sql.startsWith('/*', i)) {
      i = blockCommentEnd(sql, i);
      out += ' ';
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

/** The text of the first three arguments of the call whose `(` is at `openParen`. */
function firstThreeArguments(sql: string, openParen: number): string[] {
  let i = openParen + 1;
  const args: string[] = [];
  while (args.length < 3 && i < sql.length) {
    i = skipWhitespaceAndComments(sql, i);
    if (i >= sql.length || sql[i] === ')') break;
    const start = i;
    i = skipUntilArgEnd(sql, i);
    args.push(sql.slice(start, i));
    i = skipWhitespaceAndComments(sql, i);
    if (sql[i] !== ',') break;
    i += 1;
  }
  return args;
}

/**
 * Whether `text`, comments aside, holds the name `standard_conforming_strings`
 * (`STRING_READING`). With that setting off, a backslash in a plain string is
 * an escape, so a string this scanner reads as closed stays open on the
 * server and can hide a statement.
 */
function namesStringReading(text: string): boolean {
  return STRING_READING.test(stripComments(text));
}

/**
 * `set_config(name, value, false)` keeps the setting on the session, and a
 * `set_config` of `standard_conforming_strings` changes how the server reads
 * the strings this scanner reads, whatever its third argument.
 */
function forbiddenSetConfig(sql: string, index: number): boolean {
  const after = skipWhitespaceAndComments(sql, index);
  if (sql[after] !== '(') return false;
  const [name, , isLocal] = firstThreeArguments(sql, after);
  if (name !== undefined && namesStringReading(name)) return true;
  return (
    isLocal !== undefined && /^false$/i.test(stripComments(isLocal).trim())
  );
}

/** The setting name at `index`: a word, or a quoted name without its quotes. */
function settingNameAt(sql: string, index: number): string {
  if (sql[index] === '"') {
    const end = skipQuoted(sql, index, '"');
    return sql.slice(index + 1, end - 1).replace(/""/g, '"');
  }
  return readWord(sql, index)?.word ?? '';
}

function forbiddenAtStart(
  sql: string,
  word: { word: string; next: number },
): boolean {
  const upper = word.word.toUpperCase();
  const after = skipWhitespaceAndComments(sql, word.next);
  if (upper === 'SET') {
    const next = readWord(sql, after);
    if (!next || next.word.toUpperCase() !== 'LOCAL') return true;
    const name = skipWhitespaceAndComments(sql, next.next);
    // `SET local.name` sets the setting named `local.name` for the session.
    if (sql[name] === '.') return true;
    return namesStringReading(settingNameAt(sql, name));
  }
  if (upper === 'RESET') return true;
  if (upper === 'PREPARE') {
    const next = readWord(sql, after);
    return next !== null && next.word.toUpperCase() === 'TRANSACTION';
  }
  if (upper === 'SET_CONFIG') return forbiddenSetConfig(sql, after);
  return CONTROL_WORDS.has(upper);
}

/**
 * A transaction-control word at the start of any statement, a session `SET`
 * or `RESET`, `set_config(..., false)`, or a `SET LOCAL` or `set_config` of
 * `standard_conforming_strings`. Words inside strings, identifiers and
 * comments are not statements.
 */
function statementIsForbidden(sql: string): boolean {
  let i = 0;
  let atStart = true;
  while (i < sql.length) {
    if (atStart) {
      i = skipWhitespaceAndComments(sql, i);
      if (i >= sql.length) return false;
      const word = readWord(sql, i);
      if (word) {
        if (forbiddenAtStart(sql, word)) return true;
        i = word.next;
        atStart = false;
        continue;
      }
      atStart = false;
    }
    const c = sql[i];
    if (c === ';') {
      atStart = true;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      i = skipQuoted(sql, i, c);
      continue;
    }
    // Only E'...' reads a backslash as an escape. N'...' is a plain string.
    if ((c === 'E' || c === 'e') && sql[i + 1] === "'") {
      i = skipEscapeString(sql, i + 1);
      continue;
    }
    if ((c === 'U' || c === 'u') && sql[i + 1] === '&' && sql[i + 2] === "'") {
      i = skipQuoted(sql, i + 2, "'");
      continue;
    }
    if (c === '$') {
      const delim = dollarDelimiter(sql, i);
      if (delim) {
        const end = sql.indexOf(delim, i + delim.length);
        i = end === -1 ? sql.length : end + delim.length;
        continue;
      }
    }
    if (sql.startsWith('--', i) || sql.startsWith('/*', i)) {
      i = skipWhitespaceAndComments(sql, i);
      continue;
    }
    if (/[A-Za-z_]/.test(c ?? '')) {
      const word = readWord(sql, i);
      if (
        word &&
        word.word.toUpperCase() === 'SET_CONFIG' &&
        forbiddenSetConfig(sql, word.next)
      ) {
        return true;
      }
      i = word ? word.next : i + 1;
      continue;
    }
    i += 1;
  }
  return false;
}

function destroyClient(client: PoolClient): void {
  const connection = (
    client as unknown as {
      connection?: { stream?: { destroy(): void } };
    }
  ).connection;
  try {
    connection?.stream?.destroy();
  } catch {
    // Already closed.
  }
}

function assertAllowedSql(text: string): void {
  if (textGuardEnabled && statementIsForbidden(text)) {
    throw new Error(
      'a transaction function must not commit, roll back, or set a session parameter',
    );
  }
}

async function runQueryOnQueryable(
  queryable: Pick<PoolClient, 'query'>,
  text: string,
  values: unknown[],
): Promise<QueryResult<Record<string, unknown>>> {
  try {
    return await (
      queryable.query as (config: {
        text: string;
        values: unknown[];
        types: typeof UTC_TIMESTAMP_TYPES;
      }) => Promise<QueryResult<Record<string, unknown>>>
    )({
      text,
      values,
      types: UTC_TIMESTAMP_TYPES,
    });
  } catch (error) {
    throw attachCompatDriverMeta(error);
  }
}

function createGuardedClient(
  client: PoolClient,
  token: TransactionToken,
  state: { closed: boolean },
): { pgClient: PostgresTransactionClient; executor: PgQueryExecutor } {
  const assertOpen = (): void => {
    const poisoned = POISONED.get(token);
    if (poisoned) throw poisoned;
    if (state.closed) throw new Error(ENDED);
  };

  const runChecked = (
    text: string,
    values: unknown[],
  ): Promise<QueryResult<Record<string, unknown>>> => {
    assertOpen();
    assertAllowedSql(text);
    return runQueryOnQueryable(client, text, values);
  };

  const pgClient: PostgresTransactionClient = {
    $executeRaw(
      query: TemplateStringsArray | SqlQueryInput,
      ...values: unknown[]
    ): Promise<number> {
      const compiled = compileRawCall(query, values);
      return runChecked(compiled.text, compiled.values).then(
        (res) => res.rowCount ?? 0,
      );
    },
    $queryRaw<T = unknown>(
      query: TemplateStringsArray | SqlQueryInput,
      ...values: unknown[]
    ): Promise<T> {
      const compiled = compileRawCall(query, values);
      return runChecked(compiled.text, compiled.values).then(
        (res) => res.rows as unknown as T,
      );
    },
    $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
      return runChecked(query, values).then((res) => res.rowCount ?? 0);
    },
    $queryRawUnsafe<T = unknown>(
      query: string,
      ...values: unknown[]
    ): Promise<T> {
      return runChecked(query, values).then((res) => res.rows as unknown as T);
    },
    $transaction() {
      assertOpen();
      throw new Error(
        'a transaction function must not start a nested transaction',
      );
    },
  };

  const executor: PgQueryExecutor = {
    query<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T[]> {
      const compiled = stmt.compile();
      return runChecked(compiled.text, compiled.values).then(
        (res) => res.rows as T[],
      );
    },
    queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T | null> {
      const compiled = stmt.compile();
      return runChecked(compiled.text, compiled.values).then(
        (res) => (res.rows[0] as T | undefined) ?? null,
      );
    },
    execute(stmt: PgSqlFragment): Promise<number> {
      const compiled = stmt.compile();
      return runChecked(compiled.text, compiled.values).then(
        (res) => res.rowCount ?? 0,
      );
    },
  };

  return { pgClient, executor };
}

const SET_LOCK_TIMEOUT = "SELECT set_config('lock_timeout', $1, true)";

/**
 * Reads what the server reports on `client`'s connection, for the attempt
 * that holds it. While `fn` runs, a command tag of transaction control, or a
 * ready message that reports no open transaction, means `fn` ended, started
 * or nested a transaction, whatever the spelling: the server has already
 * parsed it.
 */
function watchReports(
  client: PoolClient,
  store: AttemptStore | undefined,
): void {
  const connection = (client as unknown as { connection?: EventEmitter })
    .connection;
  if (!connection || typeof connection.on !== 'function') return;
  const existing = WATCHES.get(connection);
  if (existing) {
    existing.store = store;
    return;
  }
  const watch = { store };
  connection.on('commandComplete', (message: { text?: unknown }) => {
    const current = watch.store;
    if (!current?.watching || typeof message?.text !== 'string') return;
    if (TRANSACTION_CONTROL_TAGS.has(message.text)) {
      current.control ??= message.text;
    }
  });
  connection.on('readyForQuery', (message: { status?: unknown }) => {
    const current = watch.store;
    if (current?.watching && message?.status === 'I') {
      current.control ??= 'no open transaction';
    }
  });
  WATCHES.set(connection, watch);
}

/**
 * PostgreSQL answers COMMIT on a failed transaction with the command tag
 * ROLLBACK and no error. Refuse that tag so a rolled-back transaction never
 * reports as committed.
 */
function refuseRolledBackCommit(result: unknown): void {
  const command = (result as { command?: unknown } | null | undefined)?.command;
  if (command === 'ROLLBACK') throw new Error(ROLLED_BACK_AT_COMMIT);
}

async function boundedRollback(
  client: PoolClient,
  rollbackTimeoutMs: number,
): Promise<Error | undefined> {
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  try {
    const pending = Promise.resolve()
      .then(() => client.query('ROLLBACK'))
      .then(
        () => undefined,
        (err: unknown) =>
          err instanceof Error ? err : new Error('ROLLBACK failed'),
      );
    const hung = new Promise<Error>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        destroyClient(client);
        resolve(new Error('ROLLBACK did not finish'));
      }, rollbackTimeoutMs);
      timer.unref();
    });
    const outcome = await Promise.race([pending, hung]);
    if (timedOut || outcome !== undefined) {
      destroyClient(client);
    }
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

const PRINTED_ADAPTER = '[postgres adapter]';
const FACTORIES = new WeakMap<Pool, object>();

/**
 * Compatibility shim retained for `prisma-pg-leak.spec.ts`. Returns a redacted
 * per-pool handle that never exposes `pool.options` to `util.inspect` or
 * `JSON.stringify`, without importing `@prisma/adapter-pg`.
 */
export function prismaPgFor(pool: Pool): object {
  const existing = FACTORIES.get(pool);
  if (existing) return existing;
  const factory = {};
  hidePrinted(factory);
  FACTORIES.set(pool, factory);
  return factory;
}

function hidePrinted(target: object): void {
  Object.defineProperty(target, inspect.custom, {
    value: () => PRINTED_ADAPTER,
    configurable: true,
  });
  Object.defineProperty(target, 'toJSON', {
    value: () => PRINTED_ADAPTER,
    configurable: true,
  });
}

function createPoolClientHandle(pool: Pool): PostgresTransactionClient {
  const txAdapter = new PostgresTransactionAdapter(pool);
  const handle: PostgresTransactionClient & { $disconnect(): Promise<void> } = {
    async $executeRaw(
      query: TemplateStringsArray | SqlQueryInput,
      ...values: unknown[]
    ): Promise<number> {
      const compiled = compileRawCall(query, values);
      const res = await runQueryOnQueryable(
        pool,
        compiled.text,
        compiled.values,
      );
      return res.rowCount ?? 0;
    },
    async $queryRaw<T = unknown>(
      query: TemplateStringsArray | SqlQueryInput,
      ...values: unknown[]
    ): Promise<T> {
      const compiled = compileRawCall(query, values);
      const res = await runQueryOnQueryable(
        pool,
        compiled.text,
        compiled.values,
      );
      return res.rows as unknown as T;
    },
    async $executeRawUnsafe(
      query: string,
      ...values: unknown[]
    ): Promise<number> {
      const res = await runQueryOnQueryable(pool, query, values);
      return res.rowCount ?? 0;
    },
    async $queryRawUnsafe<T = unknown>(
      query: string,
      ...values: unknown[]
    ): Promise<T> {
      const res = await runQueryOnQueryable(pool, query, values);
      return res.rows as unknown as T;
    },
    $transaction<T>(
      fn: (tx: PostgresTransactionClient) => Promise<T>,
    ): Promise<T> {
      return txAdapter.run((token) => fn(postgresClientOf(token)));
    },
    async $disconnect(): Promise<void> {
      // Pool lifecycle is owned by DataAccessModule.
    },
  };
  hidePrinted(handle);
  return handle;
}

function handleFor(pool: Pool): Promise<PostgresTransactionClient> {
  const existing = HANDLES.get(pool);
  if (existing) return existing;
  const created = Promise.resolve(createPoolClientHandle(pool));
  HANDLES.set(pool, created);
  return created;
}

/**
 * Opens a direct-`pg` {@link PostgresTransactionClient} compatibility handle
 * for `pool` (cached per pool). Kept for `DATA_STORE=postgres` boot checks
 * and founder-locked adapters (`PointPostgresAdapter`).
 */
export const postgresTransactionClient = {
  open(pool: Pool): Promise<PostgresTransactionClient> {
    return handleFor(pool);
  },
};

/**
 * The interactive-transaction client inside a token (the counterpart of
 * `mongoSessionOf`). Throws on a token this adapter did not make, on one whose
 * run has ended, and, at once, on a token a duplicate poisoned.
 */
export function postgresClientOf(
  tx: TransactionToken,
): PostgresTransactionClient {
  const poisoned = POISONED.get(tx);
  if (poisoned) throw poisoned;
  const live = LIVE.get(tx);
  if (!live) throw new TypeError(NOT_OURS);
  return live.client;
}

/**
 * Returns the transaction-bound {@link PgQueryExecutor} for an active
 * {@link TransactionToken} from {@link PostgresTransactionAdapter}, or falls
 * back to {@link pgDirectExecutorOf} for {@link DirectPgTransactionAdapter}.
 */
export function postgresExecutorOf(tx: TransactionToken): PgQueryExecutor {
  const poisoned = POISONED.get(tx);
  if (poisoned) throw poisoned;
  const live = LIVE.get(tx);
  if (live) {
    if (live.state.closed) throw new TypeError(NOT_OURS);
    return live.executor;
  }
  return pgDirectExecutorOf(tx);
}

/**
 * Whether `error` is a unique violation: Prisma's `P2002` (legacy shape) or
 * SQLSTATE `23505` (a `pg` error, redacted driver error, or bare COMMIT).
 */
export function isPostgresUniqueViolation(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    if ((error as { code?: unknown }).code === PRISMA_UNIQUE) return true;
  }
  return sqlStateOf(error) === UNIQUE_VIOLATION;
}

/**
 * The error to throw when a write inside `tx` meets a unique violation
 * (`if (isPostgresUniqueViolation(e)) throw postgresDuplicateIn(tx, e)`).
 * It poisons the token. The first duplicate a token meets is the one kept.
 */
export function postgresDuplicateIn(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const error = POISONED.get(tx) ?? new DuplicateKeyError(undefined, { cause });
  POISONED.set(tx, error);
  return error;
}

const CONNECTION_CODE = new Set([
  'EPIPE',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
]);

function isConnectionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as { code?: unknown; message?: unknown };
  if (record.code === 'P2028') return true;
  if (typeof record.code === 'string' && CONNECTION_CODE.has(record.code)) {
    return true;
  }
  const message = typeof record.message === 'string' ? record.message : '';
  return /connection terminated|connection closed/i.test(message);
}

function isStoreError(error: unknown): boolean {
  return (
    !(error instanceof DuplicateKeyError) &&
    (sqlStateOf(error) !== undefined || isConnectionError(error))
  );
}

/**
 * `fn` ended, started or nested the transaction. `run` never runs `fn` again
 * after it, and never reads its cause as a duplicate: writes sent before that
 * statement may already be committed.
 */
class TransactionEndedInsideError extends Error {
  /** What `fn` threw, when it threw. Not enumerable, as a native `cause` is. */
  declare readonly cause?: unknown;

  constructor(report: string, cause?: { error: unknown }) {
    super(
      `the Postgres transaction ended inside the transaction function (the server reported ${report})`,
    );
    // The API targets ES2021, whose Error constructor takes no options.
    if (cause) {
      Object.defineProperty(this, 'cause', {
        value: cause.error,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}

function asDuplicate(error: unknown): unknown {
  if (error instanceof DuplicateKeyError) return error;
  if (isPostgresUniqueViolation(error)) {
    return new DuplicateKeyError(undefined, { cause: error });
  }
  return error;
}

/**
 * `TransactionPort` on PostgreSQL through direct `pg` (no `@prisma/client` or
 * `@prisma/adapter-pg`).
 *
 * Every transaction is `REPEATABLE READ`, set with `SET LOCAL` after `BEGIN`,
 * with `lock_timeout` set via `set_config(..., true)`, so no session GUC is
 * touched and connections stay fit for a transaction-mode pooler.
 *
 * Enforces the statement-text guard (`guardClient`), server connection report
 * monitoring (`watchReports`), `RESET ALL` before `COMMIT`, rolled-back
 * `COMMIT` rejection, bounded `ROLLBACK` with socket destruction on hang,
 * `TRANSACTION_MAX_WAIT_MS` and `TRANSACTION_TIMEOUT_MS` bounds, duplicate-key
 * token poisoning, and retries on `40001`/`40P01` up to `MAX_ATTEMPTS`.
 */
export class PostgresTransactionAdapter extends TransactionPort {
  constructor(private readonly pool: Pool) {
    super();
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.once(fn);
      } catch (error) {
        if (error instanceof TransactionEndedInsideError) throw error;
        const outcome = asDuplicate(error);
        if (!isRetryableTransactionError(outcome) || attempt >= MAX_ATTEMPTS) {
          throw outcome;
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, backoffMs(attempt));
          timer.unref();
        });
      }
    }
  }

  private async acquireClient(): Promise<PoolClient> {
    let connectTimer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const connectPromise = this.pool.connect();
    void connectPromise.then(
      (lateClient) => {
        if (timedOut) {
          try {
            lateClient.release();
          } catch {
            // Already released.
          }
        }
      },
      () => undefined,
    );
    try {
      return await Promise.race([
        connectPromise,
        new Promise<never>((_resolve, reject) => {
          connectTimer = setTimeout(() => {
            timedOut = true;
            reject(
              Object.assign(
                new Error(
                  `Unable to start a transaction in the given time: exceeded ${TRANSACTION_MAX_WAIT_MS} ms`,
                ),
                { code: 'P2028' },
              ),
            );
          }, TRANSACTION_MAX_WAIT_MS);
          connectTimer.unref();
        }),
      ]);
    } finally {
      clearTimeout(connectTimer);
    }
  }

  private async once<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const client = await this.acquireClient();
    const state = { closed: false };
    const token = new PostgresTransactionToken();
    const { pgClient, executor } = createGuardedClient(client, token, state);
    LIVE.set(token, { client: pgClient, executor, state });

    let rejectLoss: (error: unknown) => void = () => undefined;
    const loss = new Promise<never>((_resolve, reject) => {
      rejectLoss = reject;
    });
    const store: AttemptStore = {
      reject: rejectLoss,
      fnSettled: false,
      watching: false,
      control: undefined,
    };

    let begun = false;
    let commitSent = false;
    let settled = false;
    let released = false;
    let releaseError: Error | boolean | undefined;
    let txTimer: NodeJS.Timeout | undefined;

    const releaseClientOnce = (err?: Error | boolean): void => {
      if (released) return;
      released = true;
      client.removeListener('error', onDead);
      try {
        if (err !== undefined) {
          client.release(err);
        } else {
          client.release();
        }
      } catch {
        // Already released or dropped.
      }
    };

    const onDead = (error?: Error): void => {
      if (settled || store.fnSettled) return;
      settled = true;
      state.closed = true;
      store.watching = false;
      clearTimeout(txTimer);
      destroyClient(client);
      releaseClientOnce(true);
      store.reject(
        error instanceof Error
          ? error
          : new Error('the Postgres connection closed'),
      );
    };

    watchReports(client, store);
    client.on('error', onDead);

    const work = attemptStore.run(store, async () => {
      try {
        txTimer = setTimeout(() => {
          if (settled || store.fnSettled) return;
          settled = true;
          state.closed = true;
          store.watching = false;
          const timeoutError = new Error(
            `Transaction timeout: exceeded ${TRANSACTION_TIMEOUT_MS} ms`,
          );
          void (async () => {
            let err: Error | boolean = true;
            if (begun && !commitSent) {
              begun = false;
              const rbErr = await boundedRollback(client, ROLLBACK_BOUND_MS);
              err = rbErr ?? false;
            }
            if (err === true || err instanceof Error) {
              destroyClient(client);
              releaseClientOnce(err);
            } else {
              releaseClientOnce();
            }
            rejectLoss(timeoutError);
          })();
        }, TRANSACTION_TIMEOUT_MS);
        txTimer.unref();

        await client.query('BEGIN');
        begun = true;
        await client.query(
          'SET LOCAL TRANSACTION ISOLATION LEVEL REPEATABLE READ',
        );
        await client.query(SET_LOCK_TIMEOUT, [LOCK_TIMEOUT]);

        store.watching = true;
        const value = await fn(token);
        state.closed = true;

        if (settled) {
          return value;
        }

        const poisoned = POISONED.get(token);
        if (poisoned) throw poisoned;

        // Settings fn changed, in any spelling, end before COMMIT.
        await client.query('RESET ALL');
        store.watching = false;
        if (store.control !== undefined) {
          throw new TransactionEndedInsideError(store.control);
        }

        store.fnSettled = true;
        commitSent = true;
        const commitResult = await client.query('COMMIT');
        begun = false;
        refuseRolledBackCommit(commitResult);
        settled = true;
        return value;
      } catch (error) {
        state.closed = true;
        store.watching = false;
        store.fnSettled = true;
        if (!settled) {
          settled = true;
          if (begun && !commitSent) {
            begun = false;
            releaseError = await boundedRollback(client, ROLLBACK_BOUND_MS);
          } else if (commitSent && isConnectionError(error)) {
            destroyClient(client);
            releaseError = true;
          }
        }
        if (error instanceof TransactionEndedInsideError) throw error;
        if (store.control !== undefined) {
          throw new TransactionEndedInsideError(store.control, { error });
        }
        const poisoned = POISONED.get(token);
        if (poisoned && (isStoreError(error) || error === poisoned)) {
          throw poisoned;
        }
        if (isPostgresUniqueViolation(error)) {
          throw new DuplicateKeyError(undefined, { cause: error });
        }
        throw error;
      } finally {
        clearTimeout(txTimer);
        store.fnSettled = true;
        state.closed = true;
        watchReports(client, undefined);
        LIVE.delete(token);
        POISONED.delete(token);
        if (store.control !== undefined) {
          destroyClient(client);
          releaseClientOnce(true);
        } else {
          releaseClientOnce(releaseError);
        }
      }
    });

    void work.catch(() => undefined);
    return Promise.race([work, loss]);
  }
}
