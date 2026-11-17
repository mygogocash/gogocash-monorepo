import { AsyncLocalStorage } from 'node:async_hooks';
import { randomInt } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import path from 'node:path';
import { inspect } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { Sql } from '@prisma/client/runtime/client';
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
const ROLLED_BACK_AT_COMMIT =
  'the Postgres transaction was not committed (the server answered COMMIT with ROLLBACK)';
const RESET_SKIPPED =
  'the Postgres transaction was not committed: RESET ALL did not run, because a statement the transaction function left running failed';
/**
 * The name of the setting that decides whether PostgreSQL reads a backslash
 * in a plain string as an escape. The text guard reads strings as it does
 * when the setting is on. A whole name in any case, as PostgreSQL matches
 * setting names: `app.standard_conforming_strings` and
 * `standard_conforming_strings_seen` are other settings.
 */
const STRING_READING = /(?<![\w.])standard_conforming_strings(?!\w)/i;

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
  /**
   * Set when the callback Prisma runs (`fn`, then the reset) settles. Prisma
   * sends its COMMIT after that.
   */
  fnSettled: boolean;
  /**
   * True while what the server reports is `fn`'s: from just before `fn` runs
   * until the reset after it returns, or until it throws.
   */
  watching: boolean;
  /** The first report showing `fn` ended, started or nested a transaction. */
  control: string | undefined;
}

/** Per checkout. `pg-pool` replaces `client.release` on every acquire. */
interface Checkout {
  settled: boolean;
  drop(): void;
  readonly store: AttemptStore | undefined;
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
 * Turns the statement-text guard off. A test uses this so a callback can send
 * transaction control or a session setting, and the backstops in
 * `PostgresTransactionAdapter` are the only checks left. With the guard off, a
 * callback's bare `ROLLBACK` reads as Prisma's own (see `arm`).
 */
let textGuardEnabled = true;
export function setPostgresTransactionTextGuardForTests(
  enabled: boolean,
): void {
  textGuardEnabled = enabled;
}

/** The SQL text of a string, or of a Prisma `Sql` value or pg query config. */
function statementText(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'object' && arg !== null) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

/**
 * The SQL text a raw call sends. A tagged template is composed as Prisma
 * composes it, so a `raw()` value is read as SQL and any other value as a
 * `$n` parameter.
 */
function rawCallText(args: readonly unknown[]): string {
  const [query, ...values] = args;
  if (Array.isArray(query) && Array.isArray((query as { raw?: unknown }).raw)) {
    return new Sql(query as readonly string[], values).text;
  }
  return statementText(query);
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

function refusesControl(args: readonly unknown[]): boolean {
  return statementIsForbidden(rawCallText(args));
}

/**
 * A proxy around Prisma's transaction client. Once `fn` settles, a method
 * call throws before it can reach the connection: a call `fn` scheduled to
 * run after it returned must not land after `RESET ALL`, and the client `fn`
 * kept must not write in autocommit or inside a later run. While `fn` runs,
 * the proxy also refuses the statements `postgresClientOf` lists, and it
 * refuses `$transaction`.
 */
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
        if (textGuardEnabled && refusesControl(args)) {
          throw new Error(
            'a transaction function must not commit, roll back, or set a session parameter',
          );
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
}

const SET_LOCK_TIMEOUT = "SELECT set_config('lock_timeout', $1, true)";

/**
 * Reads what the server reports on `client`'s connection, for the attempt
 * that holds it. While `fn` runs, a command tag of transaction control, or a
 * ready message that reports no open transaction, means `fn` ended, started
 * or nested a transaction, whatever the spelling: the server has already
 * parsed it. These messages arrive even when a later statement of the same
 * query fails and its result is lost, and a failed `PREPARE TRANSACTION`
 * gives no tag but leaves no open transaction. One pair of listeners per
 * connection: each checkout only points it at its own attempt.
 */
function watchReports(
  client: PoolClient,
  store: AttemptStore | undefined,
): void {
  const connection = (client as unknown as { connection: EventEmitter })
    .connection;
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
 * ROLLBACK and no error, and Prisma would report that COMMIT as a success.
 */
function refuseRolledBackCommit(result: unknown): unknown {
  const command = (result as { command?: unknown } | null | undefined)?.command;
  if (command === 'ROLLBACK') throw new Error(ROLLED_BACK_AT_COMMIT);
  return result;
}

function arm(client: PoolClient): void {
  // Prisma checks out the transaction's connection before the watch opens.
  // A checkout made while fn runs is fn's own, on another connection: what
  // that connection reports, and how it is released, are not the attempt's.
  const attempt = attemptStore.getStore();
  const store = attempt?.watching ? undefined : attempt;
  watchReports(client, store);
  const previous = LISTENER.get(client);
  if (previous) client.removeListener('error', previous);
  const release = client.release.bind(client);
  const checkout: Checkout = {
    settled: false,
    store,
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
      const statement = statementOf(args[0]);
      const attempt = CHECKOUT.get(client)?.store;
      if (statement === 'ROLLBACK' && attempt) {
        // Prisma ends a transaction with a bare ROLLBACK, also on its own
        // timeout while fn still runs. The text guard refuses that text from
        // fn, so what the server reports from here on is not fn's.
        attempt.watching = false;
      }
      const pending = Promise.resolve().then(() =>
        (query as (...a: unknown[]) => unknown)(...args),
      );
      // Once the callback settled, a COMMIT on the attempt's connection is
      // Prisma's. One the server rolled back must not resolve as a commit.
      if (statement === 'COMMIT' && attempt?.fnSettled) {
        return pending.then(refuseRolledBackCommit);
      }
      if (statement !== 'ROLLBACK') return pending;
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
    // A connection whose transaction fn ended, started or nested is closed,
    // not pooled: what its session holds after that is unknown.
    return release((store?.control === undefined ? err : true) as never);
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
 * Before a statement is sent, this client refuses:
 * - `BEGIN`, `START`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`, `SAVEPOINT`,
 *   `RELEASE` or `PREPARE TRANSACTION` at the start of any statement. The text
 *   is read as PostgreSQL reads it while `standard_conforming_strings` is on,
 *   its default: after whitespace (vertical tab included), `--` comments
 *   (ended by a newline or a carriage return), nested block comments and
 *   semicolons, and not inside strings, quoted names or dollar bodies;
 * - `SET` without `LOCAL` (and `SET local.name`, a session setting), `RESET`,
 *   and `set_config` whose third argument is the literal `false`;
 * - `SET LOCAL standard_conforming_strings` (the name plain or in double
 *   quotes), and `set_config` whose first argument holds that name, as a
 *   whole name in any case, with any value. With that setting off, a
 *   backslash in a plain string is an escape, so a string read here as
 *   closed stays open on the server and can hide a statement;
 * - `$transaction`;
 * - every call once `fn` has settled, including a call `fn` scheduled to run
 *   after it returned.
 *
 * A tagged template is read with its values composed as Prisma composes them,
 * so a `raw()` value is read as SQL. Other spellings pass this check: a
 * quoted `"set_config"`, a bound or cast `false`, a `DO` block, a function
 * that sets a value, and a `standard_conforming_strings` change whose name
 * the text does not hold (bound, built from parts, escaped, or set inside a
 * block or a function). `PostgresTransactionAdapter` resets a session
 * setting changed that way, except a role or session authorization: `RESET
 * ALL` does not reset those, and nothing reports them. After a
 * `standard_conforming_strings` change, a plain string can hide a statement
 * from this check; only the server's reports then catch a hidden COMMIT, and
 * writes sent before it may already be committed when the run rejects.
 * Insert-if-absent uses `ON CONFLICT`, as the contract's `insertIfAbsent`
 * does. `SET LOCAL` and `set_config(..., true)` are allowed for every other
 * setting.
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
 * `lock_timeout` is `set_config(..., true)`, local to the transaction, so the
 * connection stays fit for a transaction-mode pooler. Prisma's `timeout` does
 * not cancel a statement that is waiting on a row lock.
 *
 * `fn` must not end the transaction or leave a setting on the connection.
 * Three layers hold that, each for what the one before it cannot see:
 * - The guarded client refuses, before they are sent, the statements
 *   `postgresClientOf` lists. It is the only layer that prevents a partial
 *   commit, and no text check sees every spelling.
 * - From just before `fn` runs until `RESET ALL` answers, what the server
 *   reports on the transaction's connection is read (`watchReports`), until
 *   `fn` throws or Prisma sends its own ROLLBACK. A statement `fn` left
 *   running is read too when it arrives first. A connection `fn` checks out
 *   of the pool itself while the watch is open is not the transaction's: it
 *   is not read, and its errors and release are its own. When the
 *   reports show that `fn` ended, started or nested a transaction, `run`
 *   rejects whether `fn` returned or threw, never runs `fn` again, and
 *   closes the connection instead of pooling it. Writes sent before that
 *   statement may already be committed: this layer reports a bypass, it does
 *   not undo it.
 * - After `fn` returns, `RESET ALL` runs before COMMIT, inside the
 *   transaction, so a transaction-mode pooler sends it to the same server
 *   connection. A setting changed in the session before it, in any
 *   spelling, goes back to the connection's reset value. Startup parameters
 *   and server, database and role settings stay. COMMIT runs with the reset
 *   values, so a deferred trigger reads none of `fn`'s `SET LOCAL` values. A
 *   run that rolls back needs no reset: PostgreSQL undoes a setting changed
 *   in an aborted transaction. `RESET ALL` does not reset a role or session
 *   authorization that `set_config` changed, and it does not release
 *   advisory locks, prepared statements, temporary tables or `LISTEN`. It is
 *   one statement per committed run.
 *
 * Two checks, with no extra round trip, make sure the reset ran and the
 * transaction committed:
 * - Prisma 7.10.1 sends the statements one transaction starts in the same
 *   tick as one batch, stops at the first that fails, and resolves the rest
 *   with `undefined`, unsent. A statement `fn` left running when it returned
 *   can share that batch with `RESET ALL`. So `run` rejects, and Prisma rolls
 *   back, when `RESET ALL` returns anything but a row count.
 * - PostgreSQL answers COMMIT on a failed transaction with the tag ROLLBACK
 *   and no error. `run` reads that tag on Prisma's COMMIT and rejects,
 *   instead of returning the value of a transaction that was rolled back.
 *
 * What still passes: the client refuses calls once `fn` settles, but not a
 * query `fn` built before it returned and started only after (Prisma starts
 * a query when it is first awaited). One started before Prisma sends COMMIT
 * runs after `RESET ALL`: if it fails, the COMMIT check rejects the run; if
 * it changes a setting, the setting stays on the connection. One started
 * later never runs: Prisma refuses it as the transaction is closed, and the
 * run's result does not include it.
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

  private once<T>(
    prisma: PostgresTransactionClient,
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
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
            await tx.$executeRawUnsafe(SET_LOCK_TIMEOUT, LOCK_TIMEOUT);
            store.watching = true;
            const value = await fn(token);
            // A call fn makes from here on throws, also one it scheduled to
            // run after it returned: it would land after RESET ALL.
            state.closed = true;
            const poisoned = POISONED.get(token);
            if (poisoned) throw poisoned;
            // Settings fn changed, in any spelling, end before COMMIT.
            const reset: unknown = await tx.$executeRawUnsafe('RESET ALL');
            store.watching = false;
            if (store.control !== undefined) {
              throw new TransactionEndedInsideError(store.control);
            }
            // Prisma sends the statements a transaction starts in one tick as
            // one batch, stops at the first that fails, and resolves the rest
            // with undefined, unsent. A failing statement fn left running can
            // take RESET ALL with it, and COMMIT would then report ROLLBACK.
            if (typeof reset !== 'number') throw new Error(RESET_SKIPPED);
            return value;
          } catch (error) {
            state.closed = true;
            store.watching = false;
            if (error instanceof TransactionEndedInsideError) throw error;
            // A hidden COMMIT and then a throw: fn's error must not decide,
            // or a 40001 after the COMMIT would run fn again on its writes.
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
