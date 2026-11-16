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

/**
 * Why a spec cannot get a PostgreSQL here, or `null` when it can. The spec
 * skips with this text as the message, the way the real-MongoDB specs skip
 * without a server.
 */
export function postgresTestSkipReason(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env.POSTGRES_TEST_URL) return null;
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
  const pool = new pg.Pool({
    ...config,
    Client: GuardedClient,
  } as pg.PoolConfig);
  const connect = pool.connect.bind(pool) as AnyFunction;
  const safeConnect = (callback?: unknown): unknown => {
    if (typeof callback === 'function') {
      const done = callback as AnyFunction;
      connect((error: unknown, ...rest: unknown[]) =>
        done(error ? redactedDriverError(CONNECT_STEP, error) : error, ...rest),
      );
      return undefined;
    }
    return (connect() as Promise<pg.PoolClient>).then(
      (client) => client,
      (error: unknown) => {
        throw redactedDriverError(CONNECT_STEP, error);
      },
    );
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
  const cleanUp = (): void => {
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
    const certificate = path.join(dir, 'server.crt');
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

/**
 * Starts (or connects to) the PostgreSQL for one spec file. Call it only when
 * `postgresTestSkipReason()` is null.
 */
export async function startTestPostgres(): Promise<TestPostgres> {
  const reason = postgresTestSkipReason();
  if (reason) throw new Error(reason);
  const source = process.env.POSTGRES_TEST_URL ? 'url' : 'local';

  const local =
    source === 'local'
      ? await startLocalServer(process.env.PG18_BIN ?? DEFAULT_PG18_BIN)
      : null;
  // The value is read here and held in this closure; nothing prints it.
  const connectionString = local ? local.url : process.env.POSTGRES_TEST_URL;
  const prefix = `${TEST_SCHEMA_PREFIX}${randomBytes(4).toString('hex')}`;
  // `enableChannelBinding` is read by `pg` but missing from its type package.
  const poolOptions = (max: number): pg.PoolConfig => {
    const options = {
      connectionString,
      max,
      enableChannelBinding: true,
      // A host that does not answer fails in seconds, not minutes.
      connectionTimeoutMillis: 15_000,
    };
    return options;
  };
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

  const stop = async (): Promise<void> => {
    guard?.remove();
    let failed = 0;
    try {
      if (schemas.length > 0) {
        const pool = newGuardedPool(poolOptions(1));
        pool.on('error', () => undefined);
        try {
          for (const schema of schemas.splice(0)) {
            // Each schema on its own: one failure leaves the others dropped.
            await pool
              .query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
              .catch(() => {
                failed += 1;
              });
          }
        } finally {
          await pool.end().catch(() => undefined);
        }
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
      await local?.stop();
    }
    if (failed > 0) {
      throw new Error(
        `${failed} test schema(s) could not be dropped; drop them by the prefix ${TEST_SCHEMA_PREFIX}`,
      );
    }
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
