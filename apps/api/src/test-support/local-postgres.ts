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
 * Nothing here prints the address. A raw `pg` error can hold the host or the
 * user, and Jest prints error messages into CI logs. So every connection
 * failure is rethrown through `redactedDriverError`: a fixed step text and the
 * error code, never the message, the cause or the address. The helper hands
 * out no address; a pool it returns holds one, but not in an enumerable
 * field, so `console.log(pool)` does not show it.
 */

const DEFAULT_PG18_BIN = '/opt/homebrew/opt/postgresql@18/bin';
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

/**
 * A new error for a failed step. It holds the fixed `step` text and the
 * driver's `code` (a SQLSTATE or a Node code such as ENOTFOUND). It never
 * holds the driver's message, its `cause` or the address: all of them can
 * carry the host or the user.
 */
export function redactedDriverError(step: string, error: unknown): Error {
  const raw =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  const code = typeof raw === 'string' && raw !== '' ? raw : undefined;
  const result = new Error(`${step}: ${code ?? 'no code'}`);
  // The code stays readable for a caller that tests it, such as 57014.
  return code ? Object.assign(result, { code }) : result;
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

/**
 * Makes a pool throw `redactedDriverError` when it cannot connect. `connect`
 * and `query` take the promise form only. A failed statement keeps its own
 * error: that error comes from the server after sign-in and holds no address.
 */
function guardPool(pool: pg.Pool): pg.Pool {
  const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
  const safeConnect = async (): Promise<pg.PoolClient> => {
    try {
      return await connect();
    } catch (error) {
      throw redactedDriverError(CONNECT_STEP, error);
    }
  };
  const query = async (...args: unknown[]): Promise<unknown> => {
    const client = await safeConnect();
    try {
      const run = client.query as (...rest: unknown[]) => Promise<unknown>;
      const result = await run.apply(client, args);
      client.release();
      return result;
    } catch (error) {
      client.release(true);
      throw error;
    }
  };
  pool.connect = safeConnect as typeof pool.connect;
  pool.query = query as typeof pool.query;
  // `options` holds the address. Out of sight for `console.log` and Jest.
  Object.defineProperty(pool, 'options', { enumerable: false });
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

interface LocalServer {
  /** The address, built field by field so no line holds user and password. */
  url: string;
  stop(): Promise<void>;
}

async function startLocalServer(bin: string): Promise<LocalServer> {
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
  const prefix = `app_chrome_test_${randomBytes(4).toString('hex')}`;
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
    const pool = guardPool(new pg.Pool(poolOptions(max)));
    // A pool with no error listener turns a dropped idle connection into an
    // uncaught error.
    pool.on('error', () => undefined);
    pools.push(pool);
    return pool;
  };

  const stop = async (): Promise<void> => {
    try {
      if (schemas.length > 0) {
        const pool = guardPool(new pg.Pool(poolOptions(1)));
        pool.on('error', () => undefined);
        try {
          for (const schema of schemas) {
            await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
          }
        } finally {
          await pool.end().catch(() => undefined);
        }
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
      await local?.stop();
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
      await pool.query(`CREATE SCHEMA "${schema}"`);
      schemas.push(schema);
      return schema;
    },
    stop,
  };
}
