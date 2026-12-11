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

// The `.ts` suffix is required: the signal spec loads this file as native
// ESM (`node --input-type=module`), which does not resolve an extensionless
// TypeScript import. Jest and `tsc` accept it (`allowImportingTsExtensions`).
import { redactedDriverError } from '../data-access/postgres/redacted-driver-error.ts';
import { readDriverPostgresUrl } from '../data-access/postgres/read-driver-url.ts';

export { redactedDriverError };

/**
 * A PostgreSQL for the specs of the Postgres adapters (#6589).
 *
 * Two ways to get one:
 *
 * - `POSTGRES_TEST_URL` names a server (the Neon preview branch, later). The
 *   helper uses it as it is and never prints it. Each run makes schemas of
 *   its own with random names and drops them at the end; it touches nothing
 *   else on the server.
 * - Otherwise the helper starts a throwaway PostgreSQL 19 from the binaries
 *   in the folder `POSTGRES_TEST_BIN` names. There is no default folder:
 *   `npm run test:pg` (`scripts/postgres-test.mjs`) sets the variable, and a
 *   plain `npm test` without it starts no server. The server lives in a
 *   private temporary folder, listens on 127.0.0.1 only, on a free port, has
 *   TLS with a self-signed certificate and password sign-in, and is deleted
 *   afterwards. It never touches a PostgreSQL service on the machine.
 *
 * Without either, `postgresTestSkipReason` says why and the spec skips.
 *
 * Nothing here prints the address. A raw `pg` error can hold the host, the
 * user, the database or a role name, and Jest prints error messages into CI
 * logs. So EVERY error that leaves a pool of the helper, or a client checked
 * out of one, is replaced by `redactedDriverError` (the copy in
 * data-access/postgres, shared with the production pool): a fixed step text, the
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

/**
 * The major version of the throwaway server (#6864: 19 since Fronk's decision
 * of 21 Nov 2026; it was 18). The version check and every refusal follow
 * this one number.
 */
const POSTGRES_TEST_MAJOR = 19;

/**
 * The variable that named the binaries before #6864 moved the specs to 19.
 * It is never read as a folder. While it is set, no throwaway server starts:
 * `postgresTestBin` refuses, and so does `postgresTestSkipReason` unless
 * `POSTGRES_TEST_URL` names a server (a run on that server needs no
 * binaries). Each refusal names `POSTGRES_TEST_BIN`, so an old shell setting
 * cannot point a run at the old binaries.
 */
const LEFTOVER_BIN_VARIABLE = 'PG18_BIN';

/**
 * Why no throwaway server starts when `POSTGRES_TEST_BIN` is not set (or is
 * empty). The helper has no default folder on purpose (#6864): with one that
 * exists on a machine, every plain `npm test` there would start a server for
 * each Postgres spec file.
 */
const NO_BIN_MESSAGE = `no throwaway PostgreSQL ${POSTGRES_TEST_MAJOR} without POSTGRES_TEST_BIN: set it to the folder of the PostgreSQL ${POSTGRES_TEST_MAJOR} binaries (npm run test:pg does), or set POSTGRES_TEST_URL for a server`;

/** The folder `POSTGRES_TEST_BIN` names, or `null` when it is not set or empty. */
function namedBin(env: NodeJS.ProcessEnv): string | null {
  const bin = env.POSTGRES_TEST_BIN;
  return bin === undefined || bin === '' ? null : bin;
}

/**
 * Why no throwaway server can start from the binaries `POSTGRES_TEST_BIN`
 * names, or `null` when one can: a leftover `PG18_BIN`, no folder, a folder
 * without the binaries, a PostgreSQL that is not version 19, or no openssl.
 */
function localServerReason(env: NodeJS.ProcessEnv): string | null {
  if (env[LEFTOVER_BIN_VARIABLE] !== undefined) {
    return `${LEFTOVER_BIN_VARIABLE} is set, but the throwaway PostgreSQL is version ${POSTGRES_TEST_MAJOR} now and takes its binaries from POSTGRES_TEST_BIN: unset ${LEFTOVER_BIN_VARIABLE} (and set POSTGRES_TEST_BIN, or POSTGRES_TEST_URL for a server)`;
  }
  const bin = namedBin(env);
  if (bin === null) return NO_BIN_MESSAGE;
  for (const program of ['postgres', 'initdb']) {
    if (!existsSync(path.join(bin, program))) {
      return `no PostgreSQL ${POSTGRES_TEST_MAJOR} binaries in ${bin} (set POSTGRES_TEST_BIN, or POSTGRES_TEST_URL for a server)`;
    }
  }
  try {
    const version = execFileSync(path.join(bin, 'postgres'), ['--version'], {
      encoding: 'utf8',
    });
    const major = /\(PostgreSQL\) (\d+)\./.exec(version)?.[1];
    if (major !== String(POSTGRES_TEST_MAJOR)) {
      const found =
        major === undefined
          ? 'a PostgreSQL of an unknown version'
          : `PostgreSQL ${major}`;
      return `${bin} holds ${found}, not version ${POSTGRES_TEST_MAJOR} (set POSTGRES_TEST_BIN to the PostgreSQL ${POSTGRES_TEST_MAJOR} binaries)`;
    }
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch {
    return `the PostgreSQL ${POSTGRES_TEST_MAJOR} binaries or openssl cannot be run`;
  }
  return null;
}

/**
 * The folder the throwaway server's binaries come from: the one
 * `POSTGRES_TEST_BIN` names, and nothing else. It makes the same checks as
 * `postgresTestSkipReason` (no leftover `PG18_BIN`, the binaries are there
 * and are version 19, openssl runs) and throws that reason otherwise, also
 * while `POSTGRES_TEST_URL` is set: a spec that starts a throwaway server of
 * its own beside a named server cannot start it from the wrong binaries.
 */
export function postgresTestBin(env: NodeJS.ProcessEnv = process.env): string {
  const reason = localServerReason(env);
  const bin = namedBin(env);
  if (reason !== null || bin === null) {
    throw new Error(reason ?? NO_BIN_MESSAGE);
  }
  return bin;
}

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
 * The driver's reading of the string (which query keys are allowed, how a
 * space or a bad percent escape is refused, and the certificate check) lives
 * in `read-driver-url.ts`, shared with the pool. `pg` 8.23.1 ignores
 * `channel_binding` and only copies it; the helper switches channel binding
 * on itself. Neon's strings carry `channel_binding=require`, so that key is
 * allowed.
 */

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
  return readDriverPostgresUrl(value, node, {
    allowRootCert: (certPath) => OWN_CERTIFICATES.has(certPath),
    messages: {
      escape: ESCAPE_MESSAGE,
      keys: KEYS_MESSAGE,
      driverParse: DRIVER_PARSE_MESSAGE,
      driverTls: DRIVER_TLS_MESSAGE,
      mismatch: MISMATCH_MESSAGE,
    },
  });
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
  return localServerReason(env);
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
 * Prisma's `@prisma/adapter-pg` uses are both covered.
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
  /** Optional environment map; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Starts (or connects to) the PostgreSQL for one spec file. Call it only when
 * `postgresTestSkipReason()` is null.
 */
export async function startTestPostgres(
  options: TestPostgresOptions = {},
): Promise<TestPostgres> {
  const env = options.env ?? process.env;
  const reason = postgresTestSkipReason(env);
  if (reason) throw new Error(reason);
  const external = readExternalUrl(env);
  const source = external !== null ? 'url' : 'local';
  const stopDeadlineMs = options.stopDeadlineMs ?? STOP_DEADLINE_MS;

  const local =
    source === 'local' ? await startLocalServer(postgresTestBin()) : null;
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
