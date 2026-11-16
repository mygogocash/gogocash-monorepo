import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import pg from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';

/**
 * A PostgreSQL for the specs of the Postgres adapters (#6589).
 *
 * Two ways to get one:
 *
 * - `POSTGRES_TEST_URL` names a server (the Neon preview branch, later). The
 *   helper uses it as it is and never prints it. Each run makes schemas of
 *   its own with random names and drops them at the end; it touches nothing
 *   else on the server.
 * - Otherwise the helper starts a throwaway PostgreSQL 18 from the binaries
 *   of `PG18_BIN` (default: Homebrew's `postgresql@18`). The server lives in a
 *   private temporary folder, listens on 127.0.0.1 only, on a free port, has
 *   TLS with a self-signed certificate and password sign-in, and is deleted
 *   afterwards. It never touches a PostgreSQL service on the machine.
 *
 * Without either, `postgresTestSkipReason` says why and the spec skips.
 *
 * Nothing here prints the address. A raw `pg` error can hold the host, the
 * user, the database or a role name, and Jest prints error messages into CI
 * logs. So EVERY error that leaves a pool of the helper, or a client checked
 * out of one, is replaced by `redactedDriverError`: a fixed step text, the
 * error code, and for a server error the constraint name and the SQLSTATE
 * class. Never the message, detail, hint, where, schema, table, column,
 * routine or cause. This holds in both modes, so the local runs exercise the
 * same path as a hosted run, and every consumer of `code` or `constraint` is
 * proven on the redacted error. The cost: a local failure shows a code, not
 * the server's sentence.
 *
 * The helper hands out no address. A pool or client it returns holds one, but
 * not in an enumerable field, and `util.inspect` and `JSON.stringify` show a
 * fixed label.
 */

const DEFAULT_PG18_BIN = '/opt/homebrew/opt/postgresql@18/bin';

/**
 * Every schema the helper creates starts with this text, then eight random
 * hex characters, `_`, and the label. A person cleans up a run that was
 * killed by looking for it.
 */
export const TEST_SCHEMA_PREFIX = 'app_chrome_test_';
const LOCAL_USER = 'chrome_test';

const EMPTY_URL_MESSAGE = 'POSTGRES_TEST_URL is set but empty';
/**
 * `uselibpqcompat` changes what the driver does with `sslmode`: with it,
 * `require` encrypts without checking the certificate. It is refused outright.
 */
/**
 * The driver fills a missing host, user, password or database from PGHOST,
 * PGUSER, PGPASSWORD, PGDATABASE or a password file (and takes the user's name
 * for a missing database), so an incomplete string could reach a server or a
 * database the caller did not name. All four must be in the string.
 */
const INCOMPLETE_URL_MESSAGE =
  'POSTGRES_TEST_URL must name a host, a user, a password and a database: nothing is taken from the shell';
/**
 * With NODE_TLS_REJECT_UNAUTHORIZED=0 Node skips the certificate check on
 * every TLS connection, whatever `sslmode` says.
 */
const NODE_TLS_MESSAGE =
  'NODE_TLS_REJECT_UNAUTHORIZED=0 is set: unset it, the tests do not connect without checking the certificate';
/**
 * These libpq variables change the session or the wire protocol of the driver
 * (server options, replication mode, binary results, client encoding, SSL
 * negotiation). A hosted run refuses them while they are set. The message names
 * the variable and never its value.
 */
const REFUSED_PG_VARIABLES = [
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;
const pgVariableMessage = (name: string): string =>
  `${name} is set: unset it, the tests do not run against a named server with it`;
const LIBPQ_COMPAT_MESSAGE =
  'POSTGRES_TEST_URL must not carry uselibpqcompat: it turns off the certificate check';
const BAD_URL_MESSAGE =
  'POSTGRES_TEST_URL is not a postgres:// or postgresql:// URL';
const TLS_MESSAGE =
  'POSTGRES_TEST_URL must carry sslmode=require, sslmode=verify-ca or sslmode=verify-full: the tests do not send a password without TLS';
/**
 * With `pg` 8.23.1 and no `uselibpqcompat`, all three check the server's
 * certificate as `verify-full` does. `sslmode=verify-full` is the one that
 * prints no driver warning, so the runbook asks for it.
 */
const TLS_MODES = new Set(['require', 'verify-ca', 'verify-full']);

const KEYS_MESSAGE =
  'POSTGRES_TEST_URL may carry only sslmode and channel_binding in its query: anything else is refused';
const ESCAPE_MESSAGE =
  'POSTGRES_TEST_URL must not hold a space or a bad percent escape: the driver would read it another way';
const MISMATCH_MESSAGE =
  'POSTGRES_TEST_URL is read differently by the driver than by Node: use a plain host, user, password and database';
const DRIVER_PARSE_MESSAGE = 'the driver cannot read POSTGRES_TEST_URL';
const DRIVER_TLS_MESSAGE =
  'the driver would not check the certificate for POSTGRES_TEST_URL';

/**
 * The only query keys of a hosted string. `pg` 8.23.1 ignores
 * `channel_binding`: the keyword is not read anywhere in `pg` or
 * `pg-connection-string` 2.14.1, which only copies it into the parsed result.
 * Channel binding is switched on by the helper's own `enableChannelBinding`
 * option. Neon's default strings carry `channel_binding=require`, so the key is
 * allowed, and its value is limited to the three words libpq knows.
 */
const ALLOWED_QUERY_KEYS = new Set(['sslmode', 'channel_binding']);
const CHANNEL_BINDING_VALUES = new Set(['require', 'prefer', 'disable']);
/** What the driver's parser returns besides the query keys. */
const PARSED_KEYS = new Set([
  'user',
  'password',
  'host',
  'port',
  'database',
  'ssl',
  'sslmode',
  'sslrootcert',
  'channel_binding',
]);
/**
 * A space, or a `%` that does not start a two-digit escape. In these cases
 * `pg-connection-string` re-encodes the whole string (its line 20 to 23) and
 * reads the query keys another way than Node's `URL` does, so such a string is
 * refused instead of compared.
 */
const DRIVER_REENCODES = /\s|%(?![0-9a-f]{2})/i;

/**
 * Certificates of the throwaway servers this process started. The string of a
 * stand-in carries `sslrootcert=<its own certificate>`; no other file is
 * accepted in external mode. A real run cannot add to this set, so it cannot
 * name a CA of its own: a hosted server must have a certificate that Node
 * already trusts.
 */
const OWN_CERTIFICATES = new Set<string>();

/**
 * Where a hosted run connects. Built from what the driver's own parser
 * returned, so the pool needs no connection string.
 */
interface ExternalTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Only the stand-in's certificate; `undefined` for a real run. */
  ca: string | undefined;
}

/**
 * The server address from `POSTGRES_TEST_URL`, or `null` when the variable is
 * not in the environment. A variable that is there but empty is a mistake
 * (`$(cat file)` of a missing file gives it), so it throws instead of falling
 * back to the local server. A value that is not a postgres URL, or does not
 * ask for TLS, throws too. Every message is fixed text: none holds the value.
 * A trailing newline (a file read adds one) is cut off.
 *
 * Node's `URL` and `pg-connection-string` read a string differently in a few
 * places (a percent-encoded key, a bad escape, a `host=` key). The check
 * therefore has two halves: Node's view first, then the driver's own parser,
 * and the two must agree on where the connection goes and on TLS.
 */
function readExternalUrl(env: NodeJS.ProcessEnv): ExternalTarget | null {
  const raw = env.POSTGRES_TEST_URL;
  if (raw === undefined) return null;
  const value = raw.trim();
  if (value === '') throw new Error(EMPTY_URL_MESSAGE);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    // The error of `URL` can hold the input; it is dropped here.
    throw new Error(BAD_URL_MESSAGE);
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(BAD_URL_MESSAGE);
  }
  // `pg` lets the last `sslmode` win, so every one must be a TLS mode.
  const modes = parsed.searchParams.getAll('sslmode');
  if (modes.length === 0 || !modes.every((mode) => TLS_MODES.has(mode))) {
    throw new Error(TLS_MESSAGE);
  }
  if (parsed.searchParams.has('uselibpqcompat')) {
    throw new Error(LIBPQ_COMPAT_MESSAGE);
  }
  if (
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    parsed.pathname.length <= 1
  ) {
    throw new Error(INCOMPLETE_URL_MESSAGE);
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error(NODE_TLS_MESSAGE);
  }
  for (const name of REFUSED_PG_VARIABLES) {
    if ((env[name] ?? '') !== '') throw new Error(pgVariableMessage(name));
  }
  return driverView(value, parsed);
}

/**
 * Runs the string through the driver's own parser and returns what the pool
 * will connect with. Throws a fixed message for anything the two parsers do
 * not agree on. Nothing here prints the string or a parsed field.
 */
function driverView(value: string, node: URL): ExternalTarget {
  if (DRIVER_REENCODES.test(value)) throw new Error(ESCAPE_MESSAGE);
  // The query keys, after Node's decoding. The driver decodes the same way
  // once the string holds no space and no bad escape (checked above), and the
  // parsed keys are compared below as well.
  let ownCertificate: string | undefined;
  for (const [key, keyValue] of node.searchParams) {
    if (key === 'sslrootcert' && OWN_CERTIFICATES.has(keyValue)) {
      ownCertificate = keyValue;
      continue;
    }
    if (!ALLOWED_QUERY_KEYS.has(key)) throw new Error(KEYS_MESSAGE);
    if (key === 'channel_binding' && !CHANNEL_BINDING_VALUES.has(keyValue)) {
      throw new Error(KEYS_MESSAGE);
    }
  }

  let driver: Record<string, unknown>;
  try {
    // `parse` can quote the input in its errors, and it reads `sslrootcert`
    // from disk. Only the stand-in's own certificate can reach this point.
    driver = parseConnectionString(value) as Record<string, unknown>;
  } catch {
    throw new Error(DRIVER_PARSE_MESSAGE);
  }
  for (const key of Object.keys(driver)) {
    if (!PARSED_KEYS.has(key)) throw new Error(KEYS_MESSAGE);
  }
  if (driver.sslrootcert !== undefined && ownCertificate === undefined) {
    throw new Error(KEYS_MESSAGE);
  }

  // TLS with the certificate checked. With no `uselibpqcompat`, `pg` 8.23.1
  // gives `ssl = {}` for `require`, `verify-ca` and `verify-full`: Node's TLS
  // default, which checks the chain and the host name. Only the stand-in's
  // `ca` may be there besides, and nothing that turns the check off.
  const ssl = driver.ssl;
  if (typeof ssl !== 'object' || ssl === null) {
    throw new Error(DRIVER_TLS_MESSAGE);
  }
  const sslFields = ssl as Record<string, unknown>;
  const sslKeys = Object.keys(sslFields).filter(
    (key) => sslFields[key] !== undefined,
  );
  const expectedCa = ownCertificate !== undefined ? sslFields.ca : undefined;
  if (
    sslFields.rejectUnauthorized === false ||
    sslFields.checkServerIdentity !== undefined ||
    sslKeys.some((key) => key !== 'ca') ||
    (ownCertificate !== undefined && typeof expectedCa !== 'string') ||
    (ownCertificate === undefined && sslFields.ca !== undefined)
  ) {
    throw new Error(DRIVER_TLS_MESSAGE);
  }

  // The two parsers must agree on where the connection goes. The host is
  // compared as Node holds it (the driver decodes `%2F` to a socket path);
  // the others are decoded the way the driver decodes them.
  let user: string;
  let password: string;
  let database: string;
  try {
    user = decodeURIComponent(node.username);
    password = decodeURIComponent(node.password);
    database = decodeURI(node.pathname.slice(1));
  } catch {
    throw new Error(ESCAPE_MESSAGE);
  }
  const host = node.hostname.replace(/^\[(.+)\]$/, '$1');
  const same =
    host !== '' &&
    user !== '' &&
    password !== '' &&
    database !== '' &&
    driver.host === host &&
    driver.user === user &&
    driver.password === password &&
    driver.database === database &&
    driver.port === node.port;
  if (!same) throw new Error(MISMATCH_MESSAGE);
  const port = node.port === '' ? 5432 : Number(node.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(MISMATCH_MESSAGE);
  }
  return {
    host,
    port,
    user,
    password,
    database,
    ca: ownCertificate !== undefined ? (expectedCa as string) : undefined,
  };
}

/**
 * True when `POSTGRES_TEST_URL` names a server. Throws when the variable is
 * empty, not a postgres URL, or without a TLS `sslmode`, so a spec that asks
 * fails at once and never falls back to the local server.
 */
export function externalPostgresConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return readExternalUrl(env) !== null;
}

/**
 * Why a spec cannot get a PostgreSQL here, or `null` when it can. The spec
 * skips with this text as the message, the way the real-MongoDB specs skip
 * without a server. It THROWS (the spec fails) for a `POSTGRES_TEST_URL` that
 * is empty, is not a postgres URL, or has no TLS `sslmode`.
 */
export function postgresTestSkipReason(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (readExternalUrl(env) !== null) return null;
  const bin = env.PG18_BIN ?? DEFAULT_PG18_BIN;
  for (const program of ['postgres', 'initdb']) {
    if (!existsSync(path.join(bin, program))) {
      return `no PostgreSQL 18 binaries in ${bin} (set PG18_BIN, or POSTGRES_TEST_URL for a server)`;
    }
  }
  try {
    const version = execFileSync(path.join(bin, 'postgres'), ['--version'], {
      encoding: 'utf8',
    });
    if (!/\) 18\./.test(version)) {
      return `${bin} holds a PostgreSQL that is not version 18`;
    }
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch {
    return 'the PostgreSQL 18 binaries or openssl cannot be run';
  }
  return null;
}

export interface TestPostgres {
  /** Where the server came from. */
  readonly source: 'url' | 'local';
  /** A pool on the server. The helper ends it in `stop`. */
  newPool(max?: number): pg.Pool;
  /**
   * A new schema with a random name, dropped in `stop`. `label` is part of the
   * name, lowercase letters and digits only.
   */
  createSchema(label: string): Promise<string>;
  /** Drops the schemas, closes the pools and removes the server. */
  stop(): Promise<void>;
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const CONNECT_STEP = 'connecting to the test database failed';
const QUERY_STEP = 'a statement on the test database failed';
const CLIENT_STEP = 'a connection of the test database failed';
const POOL_STEP = 'closing the test database pool failed';
const POOL_LABEL = '[test database pool]';
const CLIENT_LABEL = '[test database client]';

/** A SQLSTATE, or a Node code such as ENOTFOUND. */
const CODE_SHAPE = /^[A-Za-z0-9_]{1,16}$/;
const SQLSTATE_SHAPE = /^[0-9A-Z]{5}$/;
/** A constraint name; anything stranger is dropped, not printed. */
const CONSTRAINT_SHAPE = /^[A-Za-z0-9_$]{1,63}$/;

/** Errors this file made, so a second pass leaves them as they are. */
const redacted = new WeakSet<object>();

function textField(error: unknown, name: string): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  try {
    const value = (error as Record<string, unknown>)[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A new error for a failed step. It holds the fixed `step` text and the
 * driver's `code` (a SQLSTATE or a Node code such as ENOTFOUND). For a server
 * error it also holds the constraint name and the SQLSTATE class. It never
 * holds the driver's message, detail, hint, where, schema, table, column,
 * routine or cause: all of them can carry the host, a user, a database, a role
 * or a table name.
 *
 * `code` and `constraint` stay readable for a caller that tests them: 57014
 * (the time limit), 22021 (a NUL character) and 23505 (a unique violation).
 */
export function redactedDriverError(step: string, error: unknown): Error {
  if (typeof error === 'object' && error !== null && redacted.has(error)) {
    return error as Error;
  }
  const rawCode = textField(error, 'code');
  const code =
    rawCode !== undefined && CODE_SHAPE.test(rawCode) ? rawCode : undefined;
  const rawConstraint = textField(error, 'constraint');
  const constraint =
    rawConstraint !== undefined && CONSTRAINT_SHAPE.test(rawConstraint)
      ? rawConstraint
      : undefined;
  const sqlstateClass =
    code !== undefined && SQLSTATE_SHAPE.test(code)
      ? code.slice(0, 2)
      : undefined;
  let message = `${step}: ${code ?? 'no code'}`;
  if (sqlstateClass) message += ` (class ${sqlstateClass})`;
  if (constraint) message += `, constraint ${constraint}`;
  const result = new Error(message);
  if (code !== undefined) Object.assign(result, { code });
  if (constraint !== undefined) Object.assign(result, { constraint });
  if (sqlstateClass !== undefined) Object.assign(result, { sqlstateClass });
  redacted.add(result);
  return result;
}

/**
 * Runs the cleanup on a normal exit and on SIGINT, SIGTERM and SIGHUP, then
 * re-raises the signal so the process still ends with that signal's status.
 * `cleanUp` is guarded to run once. `remove` takes the handlers away; call it
 * when the server is stopped normally so repeated starts do not stack
 * listeners.
 */
export function registerCleanup(
  cleanUp: () => void,
  stop: () => Promise<void>,
): { cleanUp: () => void; remove: () => void } {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    cleanUp();
  };
  const handlers = SIGNALS.map((signal) => {
    const handler = (): void => {
      remove();
      // The handlers are gone, so the signal ends the process the usual way.
      void stop()
        .catch(() => undefined)
        .finally(() => process.kill(process.pid, signal));
    };
    return [signal, handler] as const;
  });
  const remove = (): void => {
    process.removeListener('exit', once);
    for (const [signal, handler] of handlers) {
      process.removeListener(signal, handler);
    }
  };
  process.once('exit', once);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  return { cleanUp: once, remove };
}

type AnyFunction = (...args: unknown[]) => unknown;

/** Takes what a prototype method needs: the class and a replacement. */
function replaceMethod(target: object, name: string, value: AnyFunction): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/** Out of sight for `console.log`, Jest and `JSON.stringify`. */
function hideFields(target: object, names: readonly string[]): void {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(target, name)) {
      Object.defineProperty(target, name, { enumerable: false });
    }
  }
}

/** Show a fixed label to `util.inspect` and `JSON.stringify`. */
function labelObject(target: object, label: string): void {
  replaceMethod(target, inspect.custom as unknown as string, () => label);
  replaceMethod(target, 'toJSON', () => label);
}

/**
 * A `pg` client whose every error is a `redactedDriverError`: the failed
 * statement (promise or callback form), the `error` event, and a failed
 * connection. Statements as streams or cursors (a `Submittable`) are refused,
 * because their errors reach listeners the helper cannot wrap. A server
 * notice is dropped: it can name an object. The pool of the helper builds
 * its clients from this class, so a client from `pool.connect()` and the one
 * Kysely uses are both covered.
 */
class GuardedClient extends pg.Client {
  constructor(config?: string | pg.ClientConfig) {
    super(config);
    // A connection error with no listener would end the process with the
    // error. The error reaches the caller of the statement as well.
    this.on('error', () => undefined);
    hideFields(this, [
      'connectionParameters',
      'user',
      'database',
      'port',
      'host',
      'password',
      'ssl',
      'connection',
    ]);
  }
}

const clientQuery = pg.Client.prototype.query as unknown as AnyFunction;
const clientEmit = pg.Client.prototype.emit as unknown as AnyFunction;

replaceMethod(
  GuardedClient.prototype,
  'query',
  function (this: pg.Client, ...args: unknown[]): unknown {
    const first = args[0];
    if (
      typeof first === 'object' &&
      first !== null &&
      typeof (first as { submit?: unknown }).submit === 'function'
    ) {
      throw redactedDriverError(
        'a streamed statement on the test database is not supported',
        undefined,
      );
    }
    const last = args[args.length - 1];
    try {
      if (typeof last === 'function') {
        const callback = last as AnyFunction;
        args[args.length - 1] = (error: unknown, ...rest: unknown[]) =>
          callback(
            error ? redactedDriverError(QUERY_STEP, error) : error,
            ...rest,
          );
        return clientQuery.apply(this, args);
      }
      return Promise.resolve(clientQuery.apply(this, args)).then(
        (value) => value,
        (error: unknown) => {
          throw redactedDriverError(QUERY_STEP, error);
        },
      );
    } catch (error) {
      throw redactedDriverError(QUERY_STEP, error);
    }
  },
);

replaceMethod(
  GuardedClient.prototype,
  'emit',
  function (this: pg.Client, event: unknown, ...args: unknown[]): unknown {
    if (event === 'notice') return false;
    if (event === 'error') {
      return clientEmit.call(
        this,
        'error',
        redactedDriverError(CLIENT_STEP, args[0]),
        ...args.slice(1),
      );
    }
    return clientEmit.call(this, event, ...args);
  },
);
labelObject(GuardedClient.prototype, CLIENT_LABEL);

/**
 * A pool of `GuardedClient`s that throws `redactedDriverError` for every
 * failure: `connect`, `query` (both forms), `end` and the `error` event. The
 * helper's own guard sits on top of the client's, so the error of a
 * connection that failed before there was a client is covered too.
 */
function newGuardedPool(config: pg.PoolConfig): pg.Pool {
  let pool: pg.Pool;
  try {
    pool = new pg.Pool({
      ...config,
      Client: GuardedClient,
    } as pg.PoolConfig);
  } catch (error) {
    throw redactedDriverError(CONNECT_STEP, error);
  }
  const connect = pool.connect.bind(pool) as AnyFunction;
  // `pool.connect` builds the client, and the client's constructor parses the
  // address and reads TLS files. Those can throw before any promise exists
  // (`Invalid port: <value>`, `ENOENT ... '<path>'`), so the call is guarded
  // as well as the promise.
  const safeConnect = (callback?: unknown): unknown => {
    if (typeof callback === 'function') {
      const done = callback as AnyFunction;
      let called = false;
      const once = (error: unknown, ...rest: unknown[]): unknown => {
        if (called) return undefined;
        called = true;
        return done(
          error ? redactedDriverError(CONNECT_STEP, error) : error,
          ...rest,
        );
      };
      try {
        connect(once);
      } catch (error) {
        once(error);
      }
      return undefined;
    }
    try {
      return (connect() as Promise<pg.PoolClient>).then(
        (client) => client,
        (error: unknown) => {
          throw redactedDriverError(CONNECT_STEP, error);
        },
      );
    } catch (error) {
      return Promise.reject(redactedDriverError(CONNECT_STEP, error));
    }
  };
  const run = async (args: unknown[]): Promise<unknown> => {
    const client = (await safeConnect()) as pg.PoolClient;
    try {
      const result = await (client.query as AnyFunction).apply(client, args);
      client.release();
      return result;
    } catch (error) {
      client.release(true);
      throw error;
    }
  };
  const query = (...args: unknown[]): unknown => {
    const last = args[args.length - 1];
    if (typeof last === 'function') {
      const callback = last as AnyFunction;
      void run(args.slice(0, -1)).then(
        (result) => callback(undefined, result),
        (error: unknown) => callback(error),
      );
      return undefined;
    }
    return run(args);
  };
  const end = pool.end.bind(pool) as () => Promise<void>;
  const emit = pool.emit.bind(pool) as AnyFunction;
  pool.connect = safeConnect as typeof pool.connect;
  pool.query = query as typeof pool.query;
  pool.end = (async () => {
    try {
      await end();
    } catch (error) {
      throw redactedDriverError(POOL_STEP, error);
    }
  }) as typeof pool.end;
  pool.emit = ((event: unknown, ...args: unknown[]) =>
    event === 'error'
      ? emit(
          'error',
          redactedDriverError(CLIENT_STEP, args[0]),
          ...args.slice(1),
        )
      : emit(event, ...args)) as typeof pool.emit;
  // `options` holds the address. Out of sight for `console.log` and Jest.
  hideFields(pool, ['options']);
  labelObject(pool, POOL_LABEL);
  return pool;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function ended(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * A throwaway server. Exported for the helper's own spec, which needs an
 * address to stand in for a hosted one. Never print `url`.
 */
export interface LocalServer {
  /** The address, built field by field so no line holds user and password. */
  url: string;
  stop(): Promise<void>;
}

export async function startLocalServer(bin: string): Promise<LocalServer> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'app-chrome-postgres-'));
  let server: ChildProcess | undefined;
  const certificatePath = path.join(dir, 'server.crt');
  const cleanUp = (): void => {
    OWN_CERTIFICATES.delete(certificatePath);
    try {
      // SIGQUIT is PostgreSQL's immediate shutdown: the postmaster takes its
      // backends down with it. A SIGKILL would leave them behind.
      server?.kill('SIGQUIT');
    } catch {
      // Already gone.
    }
    try {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Nothing more can be done: the folder is in the temp directory.
    }
  };
  // A last resort when a worker dies without running `afterAll`, and the
  // answer to SIGINT, SIGTERM and SIGHUP.
  const guard = registerCleanup(cleanUp, () => stop());
  const stop = async (): Promise<void> => {
    guard.remove();
    try {
      server?.kill('SIGQUIT');
    } catch {
      // Already gone.
    }
    if (server) await ended(server, 5_000);
    guard.cleanUp();
  };

  try {
    const password = randomBytes(18).toString('hex');
    const passwordFile = path.join(dir, 'pw');
    writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
    const data = path.join(dir, 'data');
    const quiet: { stdio: ['ignore', 'ignore', 'inherit'] } = {
      stdio: ['ignore', 'ignore', 'inherit'],
    };
    execFileSync(
      path.join(bin, 'initdb'),
      [
        '-D',
        data,
        '-U',
        LOCAL_USER,
        `--pwfile=${passwordFile}`,
        '--auth=scram-sha-256',
        '-E',
        'UTF8',
        '--locale=C',
      ],
      quiet,
    );
    const key = path.join(dir, 'server.key');
    const certificate = certificatePath;
    execFileSync(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-days',
        '2',
        '-nodes',
        '-subj',
        '/CN=localhost',
        '-addext',
        // The helper connects to 127.0.0.1, and `verify-full` checks the
        // certificate against that address, so it needs an IP name.
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout',
        key,
        '-out',
        certificate,
      ],
      { stdio: 'ignore' },
    );
    chmodSync(key, 0o600);
    OWN_CERTIFICATES.add(certificate);

    const port = await freePort();
    const child = spawn(
      path.join(bin, 'postgres'),
      [
        '-D',
        data,
        '-p',
        String(port),
        '-c',
        'listen_addresses=127.0.0.1',
        '-c',
        'unix_socket_directories=',
        '-c',
        'ssl=on',
        '-c',
        `ssl_cert_file=${certificate}`,
        '-c',
        `ssl_key_file=${key}`,
        '-c',
        'fsync=off',
        '-c',
        `log_directory=${dir}`,
        '-c',
        'logging_collector=on',
      ],
      // The server's own log goes to the file in the private folder.
      { stdio: 'ignore' },
    );
    server = child;

    let serverGone: string | null = null;
    child.once('error', () => {
      serverGone = 'could not start postgres';
    });
    child.once('exit', (code, signal) => {
      serverGone ??= `postgres ended before it was ready (code ${code}, signal ${signal})`;
    });

    const url = new URL('postgres://127.0.0.1/postgres');
    url.port = String(port);
    url.username = LOCAL_USER;
    url.password = password;
    url.searchParams.set('sslmode', 'verify-full');
    url.searchParams.set('sslrootcert', certificate);

    const deadline = Date.now() + 30_000;
    for (;;) {
      const client = new pg.Client({ connectionString: url.href });
      try {
        await client.connect();
        await client.end();
        break;
      } catch (error) {
        await client.end().catch(() => undefined);
        if (serverGone) throw new Error(serverGone);
        if (Date.now() > deadline) {
          throw redactedDriverError('the local server did not start', error);
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    return { url: url.href, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** The longest `stop` may take before it gives up and says what is left. */
const STOP_DEADLINE_MS = 20_000;
/** A client-side limit on each `DROP SCHEMA`; a lock wait cannot hold it. */
const DROP_QUERY_TIMEOUT_MS = 15_000;

/**
 * Closes the sockets of a pool at once and then ends it, without waiting for
 * a client that is checked out. `_clients` is internal to `pg-pool`; it is the
 * only list of the pool's live clients.
 */
function forceEnd(pool: pg.Pool): void {
  const clients =
    (
      pool as unknown as {
        _clients?: Array<{ connection?: { stream?: { destroy(): void } } }>;
      }
    )._clients ?? [];
  for (const client of clients) {
    try {
      client.connection?.stream?.destroy();
    } catch {
      // Already closed.
    }
  }
  void pool.end().catch(() => undefined);
}

export interface TestPostgresOptions {
  /** How long `stop` may take; the default is 20 seconds. */
  stopDeadlineMs?: number;
}

/**
 * Starts (or connects to) the PostgreSQL for one spec file. Call it only when
 * `postgresTestSkipReason()` is null.
 */
export async function startTestPostgres(
  options: TestPostgresOptions = {},
): Promise<TestPostgres> {
  const reason = postgresTestSkipReason();
  if (reason) throw new Error(reason);
  const external = readExternalUrl(process.env);
  const source = external !== null ? 'url' : 'local';
  const stopDeadlineMs = options.stopDeadlineMs ?? STOP_DEADLINE_MS;

  const local =
    source === 'local'
      ? await startLocalServer(process.env.PG18_BIN ?? DEFAULT_PG18_BIN)
      : null;
  // The value is read here and held in this closure; nothing prints it.
  const localUrl = local ? local.url : undefined;
  // `enableChannelBinding` is read by `pg` but missing from its type package.
  const poolOptions = (max: number): pg.PoolConfig => {
    const common = {
      max,
      enableChannelBinding: true,
      // A host that does not answer fails in seconds, not minutes.
      connectionTimeoutMillis: 15_000,
    };
    if (external !== null) {
      // No connection string reaches the driver: `pg` lets the string
      // override explicit options and fills a missing field from PG*
      // variables. The fields come from the driver's own parse of the checked
      // string, and TLS with the certificate checked is set here, whatever
      // the string or PGSSLMODE said.
      return {
        ...common,
        host: external.host,
        port: external.port,
        user: external.user,
        password: external.password,
        database: external.database,
        ssl: {
          rejectUnauthorized: true,
          ...(external.ca !== undefined ? { ca: external.ca } : {}),
        },
      };
    }
    return { ...common, connectionString: localUrl };
  };
  const prefix = `${TEST_SCHEMA_PREFIX}${randomBytes(4).toString('hex')}`;
  const pools: pg.Pool[] = [];
  const schemas: string[] = [];

  const newPool = (max = 4): pg.Pool => {
    const pool = newGuardedPool(poolOptions(max));
    // A pool with no error listener turns a dropped idle connection into an
    // uncaught error.
    pool.on('error', () => undefined);
    pools.push(pool);
    return pool;
  };

  // A hosted server has no folder to delete, so a signal must drop the
  // schemas. The local server's own guard (in `startLocalServer`) handles its
  // signals, and the pools go with the process.
  const guard =
    source === 'url'
      ? registerCleanup(
          () => undefined,
          () => stop(),
        )
      : undefined;

  let dropPool: pg.Pool | undefined;
  const failedNames: string[] = [];

  const cleanUp = async (): Promise<void> => {
    try {
      if (schemas.length > 0) {
        // `query_timeout` is client-side. `statement_timeout` would travel in
        // the startup packet, which a pooler may refuse.
        const pool = newGuardedPool({
          ...poolOptions(1),
          query_timeout: DROP_QUERY_TIMEOUT_MS,
        });
        dropPool = pool;
        pool.on('error', () => undefined);
        try {
          for (const schema of schemas.slice()) {
            // Each schema on its own: one failure leaves the others dropped.
            await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).then(
              () => {
                schemas.splice(schemas.indexOf(schema), 1);
              },
              () => {
                failedNames.push(schema);
              },
            );
          }
        } finally {
          await pool.end().catch(() => undefined);
        }
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
      await local?.stop();
    }
    if (failedNames.length > 0) {
      throw new Error(
        `${failedNames.length} test schema(s) could not be dropped; drop them by the prefix ${TEST_SCHEMA_PREFIX}: ${failedNames.join(', ')}`,
      );
    }
  };

  // Bounded: a `DROP SCHEMA` can wait on a lock and `pool.end()` waits for a
  // checked-out client. Past the deadline the pools are closed by force. The
  // schema names are random and hold nothing about the server, and a person
  // needs them for the manual clean-up, so the error lists them.
  const stop = async (): Promise<void> => {
    guard?.remove();
    const work = cleanUp();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), stopDeadlineMs);
      timer.unref();
    });
    try {
      const outcome = await Promise.race([
        work.then(() => 'done' as const),
        late,
      ]);
      if (outcome === 'done') return;
    } finally {
      clearTimeout(timer);
    }
    work.catch(() => undefined);
    for (const pool of [...pools, ...(dropPool ? [dropPool] : [])]) {
      forceEnd(pool);
    }
    await local?.stop().catch(() => undefined);
    throw new Error(
      `clean-up did not finish; see the runbook (docs/runbooks/postgres-tests-on-neon-preview.md). Schemas possibly left: ${schemas.join(', ') || 'none'}`,
    );
  };

  return {
    source,
    newPool,
    async createSchema(label: string): Promise<string> {
      if (!/^[a-z0-9]+$/.test(label)) {
        throw new Error('a schema label is lowercase letters and digits');
      }
      const schema = `${prefix}_${label}`;
      const pool = newPool(1);
      // Listed first: a CREATE that fails after the server made the schema
      // (a timeout, say) is still dropped, and `IF EXISTS` covers the rest.
      schemas.push(schema);
      await pool.query(`CREATE SCHEMA "${schema}"`);
      return schema;
    },
    stop,
  };
}
