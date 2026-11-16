import { readFileSync } from 'node:fs';
import dns from 'node:dns';
import tls from 'node:tls';
import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import pg from 'pg';

import {
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from '../../test-support/local-postgres';
import { createPostgresPool } from './postgres-pool';

/**
 * Leak test for the production pool against the throwaway PostgreSQL 18.
 *
 * The helper's certificate names localhost and 127.0.0.1, so a connection to
 * that address matches. The certificate case points a different host name at
 * 127.0.0.1 and expects the driver's real altname failure. The test process
 * trusts that certificate only by wrapping tls.connect for the duration of
 * this file. NODE_EXTRA_CA_CERTS is read at process start, so it cannot be
 * set here.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[postgres pool redaction] skipped: ${skipReason}`);
}

const USER = 'zz_user_qx71';
const PASSWORD = 'zz_pass_qx71_secret';
const WRONG_PASSWORD = 'zz_wrong_pass_9f3e';
const DATABASE = 'zz_db_name_rt44';
const MISSING_DATABASE = 'zz_db_missing_9f3e';
const BAD_HOST = 'zz-host-not-in-cert.invalid';
const QUERY_MARKER = 'zzQueryMarker9f3e';
const POOL_LABEL = '[postgres pool]';
const CLIENT_LABEL = '[postgres client]';

function assertNoSecrets(text: string, secrets: readonly string[]): void {
  for (const secret of secrets) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

function postgresUrl(fields: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}): string {
  const url = new URL('postgres://localhost/db');
  url.hostname = fields.host;
  url.port = String(fields.port);
  url.username = fields.user;
  url.password = fields.password;
  url.pathname = `/${fields.database}`;
  url.searchParams.set('sslmode', 'verify-full');
  return url.href;
}

function openPool(fields: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}): pg.Pool {
  const pool = createPostgresPool({
    DATA_STORE: 'postgres',
    POSTGRES_URL: postgresUrl(fields),
  });
  if (pool === null) throw new Error('expected a pool');
  return pool;
}

async function capture<T>(run: () => Promise<T>): Promise<{
  value?: T;
  error?: unknown;
  logs: string;
}> {
  const captured: unknown[][] = [];
  const record = (...args: unknown[]) => {
    captured.push(args);
  };
  const writes: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  for (const method of [
    'log',
    'error',
    'warn',
    'debug',
    'verbose',
    'fatal',
  ] as const) {
    spies.push(jest.spyOn(Logger, method).mockImplementation(record));
    spies.push(jest.spyOn(Logger.prototype, method).mockImplementation(record));
  }
  for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const) {
    spies.push(jest.spyOn(console, method).mockImplementation(record));
  }
  for (const stream of [process.stdout, process.stderr]) {
    spies.push(
      jest.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      }),
    );
  }
  let value: T | undefined;
  let error: unknown;
  try {
    value = await run();
  } catch (caught) {
    error = caught;
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return {
    value,
    error,
    logs: [inspect(captured, { depth: 6 }), writes.join('\n')].join('\n'),
  };
}

function errorText(error: unknown): string {
  const parts = [inspect(error, { depth: 6 })];
  if (typeof error === 'object' && error !== null) {
    const record = error as { message?: unknown; stack?: unknown };
    if (typeof record.message === 'string') parts.push(record.message);
    if (typeof record.stack === 'string') parts.push(record.stack);
  }
  return parts.join('\n');
}

function trustCertificate(ca: Buffer): () => void {
  const tlsModule = tls as unknown as {
    connect: (...args: unknown[]) => unknown;
  };
  const original = tlsModule.connect;
  tlsModule.connect = (options: unknown, ...rest: unknown[]) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      !Array.isArray(options)
    ) {
      (options as { ca?: Buffer }).ca = ca;
    }
    return original(options, ...rest);
  };
  return () => {
    tlsModule.connect = original;
  };
}

function routeHost(hostname: string, address: string): () => void {
  const dnsModule = dns as unknown as {
    lookup: (...args: unknown[]) => unknown;
  };
  const original = dnsModule.lookup;
  dnsModule.lookup = (host: unknown, options: unknown, callback?: unknown) => {
    let done = callback;
    let settings = options;
    if (typeof options === 'function') {
      done = options;
      settings = undefined;
    }
    if (host === hostname && typeof done === 'function') {
      const all =
        typeof settings === 'object' &&
        settings !== null &&
        (settings as { all?: boolean }).all === true;
      if (all) {
        done(null, [{ address, family: 4 }]);
        return undefined;
      }
      done(null, address, 4);
      return undefined;
    }
    return original(host, options, callback);
  };
  return () => {
    dnsModule.lookup = original;
  };
}

describeLive('Postgres pool redaction on PostgreSQL 18', () => {
  let server: LocalServer | undefined;
  let restoreTrust: (() => void) | undefined;
  let port = 0;
  let adminPassword = '';
  const secrets: string[] = [];

  beforeAll(async () => {
    server = await startLocalServer(
      process.env.PG18_BIN ?? '/opt/homebrew/opt/postgresql@18/bin',
    );
    const parsed = new URL(server.url);
    const certificate = parsed.searchParams.get('sslrootcert');
    if (certificate === null)
      throw new Error('the throwaway server has no certificate');
    adminPassword = decodeURIComponent(parsed.password);
    port = Number(parsed.port);
    const adminUser = decodeURIComponent(parsed.username);
    secrets.push(
      USER,
      PASSWORD,
      WRONG_PASSWORD,
      DATABASE,
      MISSING_DATABASE,
      BAD_HOST,
      QUERY_MARKER,
      '127.0.0.1',
      adminPassword,
      adminUser,
      server.url,
    );
    restoreTrust = trustCertificate(readFileSync(certificate));
    const admin = new pg.Client({
      host: '127.0.0.1',
      port,
      user: adminUser,
      password: adminPassword,
      database: decodeURIComponent(parsed.pathname.slice(1)),
      ssl: { rejectUnauthorized: true, ca: readFileSync(certificate) },
    });
    try {
      await admin.connect();
      await admin.query(`CREATE ROLE ${USER} LOGIN PASSWORD '${PASSWORD}'`);
      await admin.query(`CREATE DATABASE ${DATABASE} OWNER ${USER}`);
    } finally {
      await admin.end().catch(() => undefined);
    }
  }, 60_000);

  afterAll(async () => {
    restoreTrust?.();
    await server?.stop();
  }, 30_000);

  function fields(overrides: {
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
  }) {
    return {
      host: overrides.host ?? '127.0.0.1',
      port: overrides.port ?? port,
      user: overrides.user ?? USER,
      password: overrides.password ?? PASSWORD,
      database: overrides.database ?? DATABASE,
    };
  }

  async function expectRefused(
    target: ReturnType<typeof fields>,
    code: string,
    run: (pool: pg.Pool) => Promise<unknown>,
  ): Promise<void> {
    const pool = openPool(target);
    try {
      const result = await capture(() => run(pool));
      const error = result.error as { code?: string; message?: unknown };
      expect(typeof error?.message).toBe('string');
      expect(error.code).toBe(code);
      const text = [
        errorText(result.error),
        result.logs,
        inspect(pool),
        JSON.stringify(pool),
      ].join('\n');
      assertNoSecrets(text, secrets);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  it('util.inspect and JSON.stringify show a fixed label', async () => {
    const pool = openPool(fields({}));
    try {
      const text = [inspect(pool), JSON.stringify(pool)].join('\n');
      expect(inspect(pool)).toBe(POOL_LABEL);
      expect(JSON.stringify(pool)).toBe(JSON.stringify(POOL_LABEL));
      assertNoSecrets(text, secrets);
    } finally {
      await pool.end();
    }
  });

  it('a closed port keeps ECONNREFUSED and prints no address', async () => {
    await expectRefused(fields({ port: 1 }), 'ECONNREFUSED', (pool) =>
      pool.connect(),
    );
  });

  it('a wrong password keeps 28P01 and prints no user', async () => {
    await expectRefused(fields({ password: WRONG_PASSWORD }), '28P01', (pool) =>
      pool.query('select 1'),
    );
  });

  it('a wrong database keeps 3D000 and prints no database name', async () => {
    await expectRefused(
      fields({ database: MISSING_DATABASE }),
      '3D000',
      (pool) => pool.query('select 1'),
    );
  });

  it('a host that is not in the certificate keeps the TLS code and prints no host', async () => {
    const restoreRoute = routeHost(BAD_HOST, '127.0.0.1');
    try {
      await expectRefused(
        fields({ host: BAD_HOST }),
        'ERR_TLS_CERT_ALTNAME_INVALID',
        (pool) => pool.query('select 1'),
      );
    } finally {
      restoreRoute();
    }
  });

  it('a checked-out client prints a fixed label', async () => {
    const pool = openPool(fields({}));
    let client: pg.PoolClient | undefined;
    try {
      client = await pool.connect();
      // A live client has circular sockets. Depth 0 still uses a custom
      // inspect label, and a missing toJSON throws instead of printing fields.
      let json = 'unprintable';
      try {
        json = JSON.stringify(client);
      } catch {
        json = 'unprintable';
      }
      const text = inspect(client, { depth: 0 });
      expect(text).toBe(CLIENT_LABEL);
      expect(json).toBe(JSON.stringify(CLIENT_LABEL));
      assertNoSecrets(`${text}\n${json}`, secrets);
    } finally {
      client?.release();
      await pool.end();
    }
  });

  it('a statement error keeps SQLSTATE 40001 and 40P01 and drops the server text', async () => {
    const pool = openPool(fields({}));
    try {
      const ready = await pool.query('select 1 as one');
      expect(ready.rows[0].one).toBe(1);
      for (const code of ['40001', '40P01'] as const) {
        const result = await capture(() =>
          pool.query(
            `DO $$ BEGIN RAISE EXCEPTION '${QUERY_MARKER}' USING ERRCODE = '${code}'; END $$`,
          ),
        );
        const failed = result.error as { code?: string; message?: unknown };
        expect(typeof failed?.message).toBe('string');
        expect(failed.code).toBe(code);
        const text = [errorText(result.error), result.logs].join('\n');
        assertNoSecrets(text, secrets);
      }
      const cast = await capture(() => pool.query(`SELECT '${USER}'::int`));
      expect((cast.error as { code?: string }).code).toBe('22P02');
      assertNoSecrets(
        [
          errorText(cast.error),
          cast.logs,
          inspect(pool),
          JSON.stringify(pool),
        ].join('\n'),
        secrets,
      );
    } finally {
      await pool.end();
    }
  });
});
