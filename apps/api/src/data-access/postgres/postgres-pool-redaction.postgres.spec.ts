import { readFileSync } from 'node:fs';
import dns from 'node:dns';
import tls from 'node:tls';
import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import pg from 'pg';

import {
  postgresTestBin,
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from '../../test-support/local-postgres';
import { DuplicateKeyError } from '../duplicate-key.error';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  wrapPgExecutor,
} from './pg-sql';
import { createPostgresPool } from './postgres-pool';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from './transaction.postgres.adapter';
import { isRetryableTransactionError, sqlStateOf } from './transaction-retry';
import { uniqueViolationName } from './unique-violation-name';

/**
 * Leak test for the production pool against the throwaway PostgreSQL.
 *
 * The helper's certificate names localhost and 127.0.0.1, so a connection to
 * that address matches. The certificate case points a different host name at
 * 127.0.0.1 and expects the driver's real altname failure. The test process
 * trusts that certificate only by wrapping tls.connect for the duration of
 * this file. NODE_EXTRA_CA_CERTS is read at process start, so it cannot be
 * set here.
 *
 * The boot check accepts sslmode=require and verify-ca as well as
 * verify-full, but the pool never hands the URL's TLS settings to pg: every
 * accepted mode still checks the chain and the host name. The sslmode cases
 * below hold that on a real server.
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
const EMAIL = 'zz_row_email_9f3e@example.invalid';
const POOL_LABEL = '[postgres pool]';
const QUERY_STEP = 'a statement on the database failed';
const CLIENT_STEP = 'a connection of the database failed';
const CLIENT_LABEL = '[postgres client]';

function assertNoSecrets(text: string, secrets: readonly string[]): void {
  for (const secret of secrets) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

type Target = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslmode?: 'require' | 'verify-ca' | 'verify-full';
};

function postgresUrl(fields: Target): string {
  const url = new URL('postgres://localhost/db');
  url.hostname = fields.host;
  url.port = String(fields.port);
  url.username = fields.user;
  url.password = fields.password;
  url.pathname = `/${fields.database}`;
  url.searchParams.set('sslmode', fields.sslmode ?? 'verify-full');
  return url.href;
}

function openPool(fields: Target): pg.Pool {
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

describeLive('Postgres pool redaction on PostgreSQL 19', () => {
  let server: LocalServer | undefined;
  let restoreTrust: (() => void) | undefined;
  let port = 0;
  let adminPassword = '';
  let adminUser = '';
  let adminDatabase = '';
  let ca: Buffer = Buffer.alloc(0);
  const secrets: string[] = [];

  beforeAll(async () => {
    server = await startLocalServer(postgresTestBin());
    const parsed = new URL(server.url);
    const certificatePath = parsed.searchParams.get('sslrootcert');
    if (certificatePath === null)
      throw new Error('the throwaway server has no certificate');
    ca = readFileSync(certificatePath);
    adminPassword = decodeURIComponent(parsed.password);
    port = Number(parsed.port);
    adminUser = decodeURIComponent(parsed.username);
    adminDatabase = decodeURIComponent(parsed.pathname.slice(1));
    secrets.push(
      USER,
      PASSWORD,
      WRONG_PASSWORD,
      DATABASE,
      MISSING_DATABASE,
      BAD_HOST,
      QUERY_MARKER,
      EMAIL,
      '127.0.0.1',
      adminPassword,
      adminUser,
      server.url,
    );
    restoreTrust = trustCertificate(ca);
    const admin = new pg.Client({
      host: '127.0.0.1',
      port,
      user: adminUser,
      password: adminPassword,
      database: adminDatabase,
      ssl: { rejectUnauthorized: true, ca },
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

  function fields(overrides: Partial<Target>): Target {
    return {
      host: overrides.host ?? '127.0.0.1',
      port: overrides.port ?? port,
      user: overrides.user ?? USER,
      password: overrides.password ?? PASSWORD,
      database: overrides.database ?? DATABASE,
      sslmode: overrides.sslmode,
    };
  }

  async function expectRefused(
    target: Target,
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

  it.each(['require', 'verify-ca'] as const)(
    'sslmode=%s still refuses a certificate that does not name the host',
    async (sslmode) => {
      const restoreRoute = routeHost(BAD_HOST, '127.0.0.1');
      try {
        await expectRefused(
          fields({ host: BAD_HOST, sslmode }),
          'ERR_TLS_CERT_ALTNAME_INVALID',
          (pool) => pool.query('select 1'),
        );
      } finally {
        restoreRoute();
      }
    },
  );

  it('sslmode=require connects over TLS when the certificate names the host', async () => {
    const pool = openPool(fields({ sslmode: 'require' }));
    try {
      const result = await pool.query<{ ssl: boolean }>(
        'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
      );
      expect(result.rows).toEqual([{ ssl: true }]);
    } finally {
      await pool.end();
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

  it("a checked-out client's promise query keeps 22P02 and drops the user", async () => {
    const pool = openPool(fields({}));
    let client: pg.PoolClient | undefined;
    try {
      client = await pool.connect();
      const connected = client;
      const result = await capture(() =>
        connected.query(`SELECT '${USER}'::int`),
      );
      const failed = result.error as { message?: string; severity?: string };
      expect(failed.message).toBe(`${QUERY_STEP}: 22P02 (class 22)`);
      expect(failed.severity).toBe('ERROR');
      assertNoSecrets(
        [errorText(result.error), result.logs].join('\n'),
        secrets,
      );
    } finally {
      client?.release();
      await pool.end();
    }
  });

  it('a unique violation keeps the constraint name and drops the key value', async () => {
    const pool = openPool(fields({}));
    try {
      await pool.query(
        `CREATE TABLE zz_pool_email (
          id integer PRIMARY KEY,
          email text NOT NULL,
          CONSTRAINT zz_pool_email_key UNIQUE (email)
        )`,
      );
      await pool.query(
        'INSERT INTO zz_pool_email (id, email) VALUES ($1, $2)',
        [1, EMAIL],
      );
      const result = await capture(() =>
        pool.query('INSERT INTO zz_pool_email (id, email) VALUES ($1, $2)', [
          2,
          EMAIL,
        ]),
      );
      const failed = result.error as {
        code?: string;
        constraint?: string;
        severity?: string;
        detail?: string;
        message?: string;
      };
      expect(failed.code).toBe('23505');
      expect(failed.constraint).toBe('zz_pool_email_key');
      expect(failed.severity).toBe('ERROR');
      expect(failed.detail).toBeUndefined();
      expect(failed.message).toBe(
        `${QUERY_STEP}: 23505 (class 23), constraint zz_pool_email_key`,
      );
      assertNoSecrets(
        [errorText(result.error), result.logs].join('\n'),
        secrets,
      );
    } finally {
      await pool.end();
    }
  });

  it('a client error event and its pending query stay redacted when the backend is terminated', async () => {
    const pool = openPool(fields({}));
    const admin = new pg.Client({
      host: '127.0.0.1',
      port,
      user: adminUser,
      password: adminPassword,
      database: adminDatabase,
      ssl: { rejectUnauthorized: true, ca },
    });
    let client: pg.PoolClient | undefined;
    try {
      await admin.connect();
      client = await pool.connect();
      const connected = client;
      const pidRow = await connected.query('SELECT pg_backend_pid() AS pid');
      const pid = Number((pidRow.rows[0] as { pid: unknown }).pid);
      expect(Number.isInteger(pid)).toBe(true);
      const events: unknown[] = [];
      connected.on('error', (error: unknown) => {
        events.push(error);
      });
      const pending = connected.query('SELECT pg_sleep(60)');
      const killed = await admin.query<{ terminated: boolean }>(
        'SELECT pg_terminate_backend($1) AS terminated',
        [pid],
      );
      expect(killed.rows[0].terminated).toBe(true);
      const queryError = await pending.then(
        () => Promise.reject(new Error('the query should have failed')),
        (error: unknown) => error,
      );
      const deadline = Date.now() + 5_000;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(events.length).toBeGreaterThan(0);
      // pg emits the socket close on the client. That error has no SQLSTATE.
      // The statement that was in flight receives 57P01. Either way the text
      // that leaves the client is the fixed redaction, not the driver's.
      for (const event of events) {
        const failed = event as {
          message?: string;
          severity?: string;
          code?: string;
        };
        expect(failed.message?.startsWith(`${CLIENT_STEP}:`)).toBe(true);
        expect(failed.message).not.toContain('terminated unexpectedly');
        expect(failed.message).not.toContain('administrator');
        if (failed.code === '57P01') {
          expect(failed.message).toBe(`${CLIENT_STEP}: 57P01 (class 57)`);
          expect(failed.severity).toBe('FATAL');
        }
        assertNoSecrets(errorText(event), secrets);
      }
      const failedQuery = queryError as {
        message?: string;
        severity?: string;
        code?: string;
      };
      expect(failedQuery.code).toBe('57P01');
      expect(failedQuery.message).toBe(`${QUERY_STEP}: 57P01 (class 57)`);
      expect(failedQuery.severity).toBe('FATAL');
      assertNoSecrets(errorText(queryError), secrets);
    } finally {
      try {
        client?.release(true);
      } catch {
        // The terminated connection is already gone.
      }
      await admin.end().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }
  }, 20_000);

  it('direct pg executors and transaction adapters map 23505 to the constraint name and preserve 40001/40P01 without leaking secrets', async () => {
    const pool = openPool(fields({}));
    const executor = wrapPgExecutor(pool);
    const directTx = new DirectPgTransactionAdapter(pool, { maxAttempts: 1 });
    const txAdapter = new PostgresTransactionAdapter(pool);
    try {
      await executor.execute(
        pgSql`CREATE TABLE zz_adapter_email (
          id integer PRIMARY KEY,
          email text NOT NULL,
          CONSTRAINT zz_adapter_email_key UNIQUE (email)
        )`,
      );
      await executor.execute(
        pgSql`INSERT INTO zz_adapter_email (id, email) VALUES (${1}, ${EMAIL})`,
      );

      const duplicate = await capture(() =>
        executor.execute(
          pgSql`INSERT INTO zz_adapter_email (id, email) VALUES (${2}, ${EMAIL})`,
        ),
      );
      expect(sqlStateOf(duplicate.error)).toBe('23505');
      expect(uniqueViolationName(duplicate.error)).toBe('zz_adapter_email_key');
      assertNoSecrets(
        [errorText(duplicate.error), duplicate.logs].join('\n'),
        secrets,
      );

      const txDuplicate = await capture(() =>
        txAdapter.run((tx) =>
          postgresExecutorOf(tx).execute(
            pgSql`INSERT INTO zz_adapter_email (id, email) VALUES (${3}, ${EMAIL})`,
          ),
        ),
      );
      expect(txDuplicate.error).toBeInstanceOf(DuplicateKeyError);
      expect(
        uniqueViolationName((txDuplicate.error as DuplicateKeyError).cause),
      ).toBe('zz_adapter_email_key');
      assertNoSecrets(
        [errorText(txDuplicate.error), txDuplicate.logs].join('\n'),
        secrets,
      );

      const serialization = await capture(() =>
        executor.execute(
          pgSql`DO $$ BEGIN RAISE EXCEPTION 'zzQueryMarker9f3e' USING ERRCODE = '40001'; END $$`,
        ),
      );
      expect(sqlStateOf(serialization.error)).toBe('40001');
      expect(isRetryableTransactionError(serialization.error)).toBe(true);
      assertNoSecrets(
        [errorText(serialization.error), serialization.logs].join('\n'),
        secrets,
      );

      const deadlock = await capture(() =>
        directTx.run((tx) =>
          pgDirectExecutorOf(tx).execute(
            pgSql`DO $$ BEGIN RAISE EXCEPTION 'zzQueryMarker9f3e' USING ERRCODE = '40P01'; END $$`,
          ),
        ),
      );
      expect(sqlStateOf(deadlock.error)).toBe('40P01');
      expect(isRetryableTransactionError(deadlock.error)).toBe(true);
      assertNoSecrets(
        [errorText(deadlock.error), deadlock.logs].join('\n'),
        secrets,
      );
    } finally {
      await pool.end().catch(() => undefined);
    }
  });
});
