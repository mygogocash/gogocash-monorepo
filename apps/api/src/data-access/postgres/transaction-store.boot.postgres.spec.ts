import { inspect } from 'node:util';

import pg from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { POSTGRES_POOL } from '../data-access.module';
import {
  POSTGRES_CLIENT_MISSING_MESSAGE,
  POSTGRES_POOL_MISSING_MESSAGE,
} from '../transaction.mongo.adapter';
import { TransactionPort } from '../transaction.port';
import {
  compileTransactionModules,
  TRANSACTION_MODULES,
} from '../transaction-store.testing';
import { generatePrismaClient } from './generate-prisma-client';
import {
  PostgresTransactionAdapter,
  postgresTransactionClient,
} from './transaction.postgres.adapter';

/**
 * DATA_STORE=postgres on the throwaway server: one pool, the Postgres
 * adapter, pool.end on close, and the two fail-closed boots.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[transaction store boot] skipped: ${skipReason}`);
}

const TOUCHED = [
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_PRODUCTION_ENABLED',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT_NAME',
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

type EnvSnapshot = Record<(typeof TOUCHED)[number], string | undefined>;

function snapshotEnv(): EnvSnapshot {
  return Object.fromEntries(
    TOUCHED.map((key) => [key, process.env[key]]),
  ) as EnvSnapshot;
}

function restoreEnv(saved: EnvSnapshot): void {
  for (const key of TOUCHED) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function checkedUrl(pool: pg.Pool): string {
  const raw = (pool as unknown as { options?: { connectionString?: string } })
    .options?.connectionString;
  if (!raw) throw new Error('the throwaway server has no connection string');
  const parsed = new URL(raw);
  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!user || !password || !database || !parsed.hostname || !parsed.port) {
    throw new Error('the throwaway server URL is incomplete');
  }
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${parsed.hostname}:${parsed.port}/${encodeURIComponent(database)}?sslmode=require&channel_binding=require`;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `${message}\n${inspect(error, { depth: 6 })}`;
}

describeLive('DATA_STORE=postgres boots one transaction pool', () => {
  let server: TestPostgres;
  let saved: EnvSnapshot;
  let postgresUrl = '';
  let user = '';
  let password = '';

  beforeAll(async () => {
    saved = snapshotEnv();
    server = await startTestPostgres();
    const probe = server.newPool(1);
    try {
      postgresUrl = checkedUrl(probe);
      const parsed = new URL(postgresUrl);
      user = decodeURIComponent(parsed.username);
      password = decodeURIComponent(parsed.password);
    } finally {
      await probe.end().catch(() => undefined);
    }
    generatePrismaClient();
  }, 180_000);

  afterAll(async () => {
    restoreEnv(saved);
    await server?.stop();
  });

  beforeEach(() => {
    restoreEnv(saved);
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = postgresUrl;
    process.env.NODE_ENV = 'test';
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.POSTGRES_PRODUCTION_ENABLED;
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    delete process.env.PGOPTIONS;
    delete process.env.PGREPLICATION;
    delete process.env.PGBINARY;
    delete process.env.PGCLIENT_ENCODING;
    delete process.env.PGSSLNEGOTIATION;
  });

  afterEach(() => {
    restoreEnv(saved);
    jest.restoreAllMocks();
  });

  function assertNoSecrets(text: string): void {
    expect(text).not.toContain(password);
    expect(text).not.toContain(user);
    expect(text).not.toContain(postgresUrl);
    expect(text).not.toContain('postgres://');
    expect(text).not.toContain('postgresql://');
  }

  function poolOf(port: TransactionPort): pg.Pool {
    return (port as unknown as { pool: pg.Pool }).pool;
  }

  it('shares one pool, resolves the Postgres adapter, and ends the pool on close', async () => {
    const constructed: pg.Pool[] = [];
    const Actual = pg.Pool;
    jest.spyOn(pg, 'Pool').mockImplementation((config?: pg.PoolConfig) => {
      const pool = new Actual(config);
      constructed.push(pool);
      return pool;
    });

    const moduleRef = await compileTransactionModules();
    let closed = false;
    try {
      const ports = TRANSACTION_MODULES.map((mod) =>
        moduleRef.select(mod).get(TransactionPort),
      );
      for (const port of ports) {
        expect(port).toBeInstanceOf(PostgresTransactionAdapter);
      }
      const pools = ports.map((port) => poolOf(port));
      expect(pools.every((pool) => pool === pools[0])).toBe(true);
      expect(constructed).toEqual([pools[0]]);

      const client = await postgresTransactionClient.open(pools[0]);
      await (
        client as unknown as { $disconnect?: () => Promise<void> }
      ).$disconnect?.();
      const end = jest.spyOn(pools[0], 'end');
      await moduleRef.close();
      closed = true;
      expect(end).toHaveBeenCalledTimes(1);
    } finally {
      if (!closed) await moduleRef.close().catch(() => undefined);
    }
  });

  it('fails the boot when the pool is null, and the message has no address', async () => {
    let caught: unknown;
    try {
      await compileTransactionModules((builder) =>
        builder.overrideProvider(POSTGRES_POOL).useValue(null),
      );
      caught = new Error('boot succeeded');
    } catch (error) {
      caught = error;
    }
    const text = errorText(caught);
    expect(text).toContain(POSTGRES_POOL_MISSING_MESSAGE);
    assertNoSecrets(text);
  });

  it('fails the boot when the client does not load, and the message has no address', async () => {
    const open = postgresTransactionClient.open;
    postgresTransactionClient.open = async () => {
      throw new Error(`postgres://${user}:${password}@127.0.0.1/postgres`);
    };
    let caught: unknown;
    try {
      await compileTransactionModules();
      caught = new Error('boot succeeded');
    } catch (error) {
      caught = error;
    } finally {
      postgresTransactionClient.open = open;
    }
    const text = errorText(caught);
    expect(text).toContain(POSTGRES_CLIENT_MISSING_MESSAGE);
    assertNoSecrets(text);
  });
});
