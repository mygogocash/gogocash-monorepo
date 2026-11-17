import { AsyncLocalStorage } from 'node:async_hooks';
import { randomInt } from 'node:crypto';
import path from 'node:path';
import { inspect } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import type { Sql } from '@prisma/client/runtime/client';
import type { Pool, PoolClient } from 'pg';

import { DuplicateKeyError } from '../duplicate-key.error';
import { TransactionPort, type TransactionToken } from '../transaction.port';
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
 * Prisma's interactive-transaction limits, passed on every run. Neither
 * cancels a statement that is already waiting on a lock: `lock_timeout`
 * does, and it is shorter than `TRANSACTION_TIMEOUT_MS`.
 *
 * `maxWait` covers taking a connection and `BEGIN`. Prisma's default is
 * 2 s. The pool reaps an idle connection after 10 s, so the next money
 * write opens a new one inside this wait, and a cold connect can take
 * longer than 2 s. 5 s stays under the pool's 15 s connection timeout.
 * `run` does not retry the refusal: nothing has started.
 */
export const TRANSACTION_MAX_WAIT_MS = 5_000;
export const TRANSACTION_TIMEOUT_MS = 12_000;

/**
 * Server-side lock wait, set inside every transaction with
 * `set_config(..., true)`, the local form of `SET LOCAL`. Shorter than
 * `TRANSACTION_TIMEOUT_MS`, so a blocked statement ends on the server before
 * Prisma reports that the transaction expired. Longer than the shared
 * contract's 2 s coordination, so that wait is not cut off.
 */
export const LOCK_TIMEOUT = '6s';

/** A ROLLBACK that never answers is abandoned after this, and the connection destroyed. */
export const ROLLBACK_BOUND_MS = 3_000;

const UNIQUE_VIOLATION = '23505';
const PRISMA_UNIQUE = 'P2002';
const ENDED = 'the Postgres transaction has ended';
const NOT_OURS = 'not a PostgreSQL transaction token';

/**
 * The generated client's entry file (the `output` of prisma/schema.prisma), for
 * the code that loads it from `loadedFrom`, its own `__filename`. This file
 * sits in `src/data-access/postgres` and, once built, in
 * `dist/data-access/postgres` (swc strips the leading `src`), so the same
 * three steps up reach `apps/api` from both.
 *
 * The extension follows the loader's. Built code is `.js`, and Node refuses to
 * load a `.ts` file from `node_modules`, so it loads the client that
 * `npm run prisma:compile` compiled next to the `.ts`. Source run through a
 * TypeScript loader (Jest, `npm start`) loads the `.ts` that `prisma generate`
 * writes. There is no probe for whichever file exists: a build without the
 * compile step must fail to load, not fall back to a file Node refuses.
 */
export function generatedClientFile(loadedFrom: string): string {
  return path.join(
    __dirname,
    '../../../node_modules/.generated/prisma',
    `client${path.extname(loadedFrom)}`,
  );
}

/** Only a path here: `handleFor` loads it, so a Mongo boot loads no client. */
const CLIENT_FILE = generatedClientFile(__filename);

/**
 * The Prisma client members this adapter uses. Structural on purpose: nothing
 * imports the generated client, so `tsc` passes before `prisma generate`.
 * `Sql` is the installed runtime's type. `postgresClientOf` returns this.
 */
export interface PostgresTransactionClient {
  $executeRaw(
    query: TemplateStringsArray | Sql,
    ...values: unknown[]
  ): Promise<number>;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray | Sql,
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
  /** Set when `fn` settles. COMMIT and ROLLBACK happen after that. */
  fnSettled: boolean;
}

/** Per checkout. `pg-pool` replaces `client.release` on every acquire. */
interface Checkout {
  settled: boolean;
  drop(): void;
}

interface Live {
  readonly client: PostgresTransactionClient;
  readonly state: { closed: boolean };
}

const HANDLES = new WeakMap<Pool, Promise<PostgresTransactionClient>>();
const ARMED = new WeakSet<Pool>();
const QUERY_WRAPPED = new WeakSet<PoolClient>();
const CHECKOUT = new WeakMap<PoolClient, Checkout>();
const LISTENER = new WeakMap<PoolClient, (error?: Error) => void>();
const attemptStore = new AsyncLocalStorage<AttemptStore>();

/**
 * The client of each live token. A token holds no readable client, so
 * `postgresClientOf` is the only way to it. A token is live only while its
 * run of `fn` has not settled.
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
 * Turns the statement-text guard off. A test uses this so a callback can end
 * the transaction and the `now()` backstop is the only check left.
 */
let textGuardEnabled = true;
export function setPostgresTransactionTextGuardForTests(
  enabled: boolean,
): void {
  textGuardEnabled = enabled;
}

/** The SQL text of a string, a Prisma `Sql` value, or a tagged template. */
function statementText(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (Array.isArray(arg)) {
    return arg
      .filter((part): part is string => typeof part === 'string')
      .join('');
  }
  if (typeof arg === 'object' && arg !== null) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

function statementOf(arg: unknown): string {
  return statementText(arg).trim().toUpperCase();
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

function skipWhitespaceAndComments(sql: string, index: number): number {
  let i = index;
  while (i < sql.length) {
    const c = sql[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
      i += 1;
      continue;
    }
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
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
      const nl = sql.indexOf('\n', i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      out += ' ';
      continue;
    }
    if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

/** `set_config(name, value, false)` keeps the setting on the session. */
function setConfigThirdIsFalse(sql: string, openParen: number): boolean {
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
  if (args.length < 3) return false;
  return /^false$/i.test(stripComments(args[2] ?? '').trim());
}

function forbiddenSetConfig(sql: string, index: number): boolean {
  const after = skipWhitespaceAndComments(sql, index);
  return sql[after] === '(' && setConfigThirdIsFalse(sql, after);
}

function forbiddenAtStart(
  sql: string,
  word: { word: string; next: number },
): boolean {
  const upper = word.word.toUpperCase();
  const after = skipWhitespaceAndComments(sql, word.next);
  if (upper === 'SET') {
    const next = readWord(sql, after);
    return !next || next.word.toUpperCase() !== 'LOCAL';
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
 * or `RESET`, or `set_config(..., false)`. Words inside strings, identifiers
 * and comments are not statements.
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
    if (
      (c === 'E' || c === 'e' || c === 'N' || c === 'n') &&
      sql[i + 1] === "'"
    ) {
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

/**
 * A proxy around Prisma's transaction client. After the run settles, a method
 * call throws before it can reach the connection: the client `fn` kept must
 * not write in autocommit, and must not write inside a later run. While the
 * run is open, the proxy also refuses a statement that would end the
 * transaction or leave a session setting, and it refuses `$transaction`.
 */
function refusesControl(arg: unknown): boolean {
  return statementIsForbidden(statementText(arg));
}

function guardClient(
  tx: PostgresTransactionClient,
  state: { closed: boolean },
): PostgresTransactionClient {
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return () => {
          if (state.closed) throw new Error(ENDED);
          throw new Error(
            'a transaction function must not start a nested transaction',
          );
        };
      }
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (state.closed) throw new Error(ENDED);
        if (textGuardEnabled && refusesControl(args[0])) {
          throw new Error(
            'a transaction function must not commit, roll back, or set a session parameter',
          );
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
}

const STAMP_WITH_LOCK = `SELECT set_config('lock_timeout', $1, true) AS applied,
  (extract(epoch FROM now()) * 1000000)::bigint::text AS started`;
const STAMP_ONLY =
  'SELECT (extract(epoch FROM now()) * 1000000)::bigint::text AS started';

/**
 * `now()` as microseconds since the epoch. It is constant for one
 * transaction, and a later transaction has a different value. Text keeps the
 * microseconds Prisma would drop on a Date, and the epoch is not affected by
 * a `SET LOCAL` of TimeZone or DateStyle.
 */
async function transactionStamp(
  tx: PostgresTransactionClient,
  withLockTimeout: boolean,
): Promise<string> {
  const rows = await tx.$queryRawUnsafe<Array<{ started?: unknown }>>(
    withLockTimeout ? STAMP_WITH_LOCK : STAMP_ONLY,
    ...(withLockTimeout ? [LOCK_TIMEOUT] : []),
  );
  const started = rows[0]?.started;
  if (typeof started !== 'string' || started.length === 0) {
    throw new Error('the Postgres transaction did not report its timestamp');
  }
  return started;
}

function arm(client: PoolClient): void {
  const store = attemptStore.getStore();
  const previous = LISTENER.get(client);
  if (previous) client.removeListener('error', previous);
  const release = client.release.bind(client);
  const checkout: Checkout = {
    settled: false,
    drop() {
      destroyClient(client);
      try {
        release(true);
      } catch {
        // The pool already dropped it.
      }
    },
  };
  CHECKOUT.set(client, checkout);
  const onDead = (error?: Error) => {
    const current = CHECKOUT.get(client);
    // After fn settles, Prisma's COMMIT or ROLLBACK result decides. A reply
    // that already arrived must not be reported as a failure.
    if (!current || current.settled || store?.fnSettled) return;
    current.settled = true;
    client.removeListener('error', onDead);
    current.drop();
    store?.reject(
      error instanceof Error
        ? error
        : new Error('the Postgres connection closed'),
    );
  };
  LISTENER.set(client, onDead);
  client.on('error', onDead);
  if (!QUERY_WRAPPED.has(client)) {
    const query = client.query.bind(client);
    client.query = ((...args: unknown[]) => {
      const pending = Promise.resolve().then(() =>
        (query as (...a: unknown[]) => unknown)(...args),
      );
      if (statementOf(args[0]) !== 'ROLLBACK') return pending;
      let timer: NodeJS.Timeout | undefined;
      const hung = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const current = CHECKOUT.get(client);
          if (current && !current.settled) {
            current.settled = true;
            current.drop();
          }
          reject(new Error('ROLLBACK did not finish'));
        }, ROLLBACK_BOUND_MS);
        timer.unref();
      });
      pending.then(
        () => clearTimeout(timer),
        () => clearTimeout(timer),
      );
      return Promise.race([pending, hung]);
    }) as typeof client.query;
    QUERY_WRAPPED.add(client);
  }
  client.release = ((err?: boolean | Error) => {
    const current = CHECKOUT.get(client);
    if (current) current.settled = true;
    client.removeListener('error', onDead);
    return release(err as never);
  }) as typeof client.release;
}

function watch(pool: Pool): void {
  if (ARMED.has(pool)) return;
  ARMED.add(pool);
  const connect = pool.connect.bind(pool);
  pool.connect = ((...args: unknown[]) => {
    if (typeof args[0] === 'function') {
      return (connect as (...a: unknown[]) => unknown)(...args);
    }
    return Promise.resolve(connect()).then((client) => {
      arm(client);
      return client;
    });
  }) as typeof pool.connect;
}

const PRINTED_ADAPTER = '[postgres adapter]';
const FACTORIES = new WeakMap<Pool, PrismaPg>();

/**
 * `PrismaPg` copies `pool.options` onto its `config` by reference, and that
 * copy is what `util.inspect` and `JSON.stringify` print. Replace `config`
 * here. The pool's own options stay as the driver needs them.
 */
export function prismaPgFor(pool: Pool): PrismaPg {
  const existing = FACTORIES.get(pool);
  if (existing) return existing;
  const factory = new PrismaPg(pool as never);
  const sealed = {};
  hidePrinted(sealed);
  Object.defineProperty(factory, 'config', {
    value: sealed,
    enumerable: true,
    writable: true,
    configurable: true,
  });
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

function handleFor(pool: Pool): Promise<PostgresTransactionClient> {
  const existing = HANDLES.get(pool);
  if (existing) return existing;
  // `require`, not `import()`. `.swcrc` keeps `import()` native in the built
  // code, and Node's import of the compiled CommonJS client does not see its
  // named exports: `PrismaClient` would be undefined there, while Jest, which
  // turns `import()` into `require`, passed. `require` is the same call in
  // both.
  const created = (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const generated = require(CLIENT_FILE) as {
      PrismaClient: new (options: {
        adapter: unknown;
      }) => PostgresTransactionClient;
    };
    return new generated.PrismaClient({
      adapter: prismaPgFor(pool),
    });
  })();
  HANDLES.set(pool, created);
  return created;
}

/** Boot loads the client through this, so a missing client fails the boot. */
export const postgresTransactionClient = {
  open(pool: Pool): Promise<PostgresTransactionClient> {
    return handleFor(pool);
  },
};

/**
 * The interactive-transaction client inside a token (the counterpart of
 * `mongoSessionOf`). Throws on a token this adapter did not make, on one whose
 * run has ended, and, at once, on a token a duplicate poisoned.
 *
 * `fn` must never end the transaction or leave a setting on the connection.
 * It must not send `BEGIN`, `START`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`,
 * `SAVEPOINT`, `RELEASE` or `PREPARE TRANSACTION`, including after a
 * semicolon or a leading comment, and it must not call `$transaction`. It
 * must not send `SET` without `LOCAL`, `RESET`, or `set_config` whose third
 * argument is false. Insert-if-absent uses `ON CONFLICT`, as the contract's
 * `insertIfAbsent` does. `SET LOCAL` and `set_config(..., true)` are allowed.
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
 * Whether `error` is a unique violation: Prisma's `P2002` (a model write) or
 * SQLSTATE 23505 (a raw `P2010`, a `pg` error, or a bare COMMIT).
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

function asDuplicate(error: unknown): unknown {
  if (error instanceof DuplicateKeyError) return error;
  if (isPostgresUniqueViolation(error)) {
    return new DuplicateKeyError(undefined, { cause: error });
  }
  return error;
}

/**
 * `TransactionPort` on PostgreSQL through Prisma 7.10.1 (`@prisma/adapter-pg`
 * on a `pg` pool). The transaction provider builds one when
 * `DATA_STORE=postgres`. Tests also build it from a pool.
 *
 * Every transaction is REPEATABLE READ, set with `SET LOCAL` after Prisma's
 * `BEGIN`. Prisma's `isolationLevel` option sends a second statement, `SET
 * TRANSACTION`, and on a direct connection that leaves `transaction_isolation`
 * with source `session` after COMMIT. `SET LOCAL` does not. Nothing here sets
 * a session GUC, so the connection is fit for a transaction-mode pooler.
 *
 * `lock_timeout` is `set_config(..., true)` in the same statement that reads
 * `now()`. That is local to the transaction, so the connection stays fit for
 * a transaction-mode pooler. Prisma's `timeout` does not cancel a statement
 * that is waiting on a row lock.
 *
 * `fn` must not end the transaction or set a session value. The guarded
 * client refuses those statements. Text matching cannot see every form, so
 * after `fn` returns `now()` is read again. A different timestamp means `fn`
 * ended the transaction, and `run` rejects before COMMIT. One extra round
 * trip: the first read replaces the old `SET LOCAL lock_timeout` statement.
 *
 * `fn` runs again, up to `MAX_ATTEMPTS`, after 40001 or 40P01, whether `fn`
 * or COMMIT raised it, in any of Prisma's three error shapes. A connection
 * lost at COMMIT is not re-run. A unique violation ends the run as
 * `DuplicateKeyError` after one attempt.
 */
export class PostgresTransactionAdapter extends TransactionPort {
  constructor(private readonly pool: Pool) {
    super();
    watch(pool);
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const prisma = await handleFor(this.pool);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.once(prisma, fn);
      } catch (error) {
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

  private once<T>(
    prisma: PostgresTransactionClient,
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    let rejectLoss: (error: unknown) => void = () => undefined;
    const loss = new Promise<never>((_resolve, reject) => {
      rejectLoss = reject;
    });
    const store: AttemptStore = { reject: rejectLoss, fnSettled: false };
    return attemptStore.run(store, () => {
      const transaction = prisma.$transaction(
        async (tx) => {
          const state = { closed: false };
          const token = new PostgresTransactionToken();
          LIVE.set(token, { client: guardClient(tx, state), state });
          try {
            // Before any query of fn. Prisma has already sent BEGIN.
            await tx.$executeRawUnsafe(
              'SET LOCAL TRANSACTION ISOLATION LEVEL REPEATABLE READ',
            );
            const started = await transactionStamp(tx, true);
            const value = await fn(token);
            const poisoned = POISONED.get(token);
            if (poisoned) throw poisoned;
            const ended = await transactionStamp(tx, false);
            if (ended !== started) {
              throw new Error(
                'the Postgres transaction ended inside the transaction function',
              );
            }
            return value;
          } catch (error) {
            const poisoned = POISONED.get(token);
            if (poisoned && (isStoreError(error) || error === poisoned)) {
              throw poisoned;
            }
            if (isPostgresUniqueViolation(error)) {
              throw new DuplicateKeyError(undefined, { cause: error });
            }
            throw error;
          } finally {
            store.fnSettled = true;
            state.closed = true;
            LIVE.delete(token);
            POISONED.delete(token);
          }
        },
        {
          maxWait: TRANSACTION_MAX_WAIT_MS,
          timeout: TRANSACTION_TIMEOUT_MS,
        },
      );
      void transaction.catch(() => undefined);
      return Promise.race([transaction, loss]);
    });
  }
}
