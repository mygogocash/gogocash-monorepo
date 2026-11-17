import { readFileSync } from 'node:fs';
import tls from 'node:tls';
import { inspect } from 'node:util';

import pg from 'pg';

import {
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from '../../test-support/local-postgres';
import { describeTransactionContract } from '../transaction.contract';
import type { TransactionToken } from '../transaction.port';
import { generatePrismaClient } from './generate-prisma-client';
import { createPostgresPool } from './postgres-pool';
import {
  PostgresTransactionAdapter,
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
} from './transaction.postgres.adapter';

/**
 * #6408 F9: the shared transaction contract, unchanged, on the pool
 * `createPostgresPool` builds for production. The sibling spec still runs
 * the same contract on the test-support pool. A test-support pool that
 * drops `severity` hides the `P2010` path this file exists to prove.
 *
 * TLS matches `postgres-pool-redaction.postgres.spec.ts`: the throwaway
 * server's certificate is trusted by wrapping `tls.connect`, because
 * `NODE_EXTRA_CA_CERTS` is read at process start. The factory reads
 * `DATA_STORE`, `POSTGRES_URL` and the pool settings. No pg options are
 * passed by hand, and nothing here connects to a remote server.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[transaction production pool] skipped: ${skipReason}`);
}

const SCHEMA = 'txf9';
const TABLE = 'tx_contract_rows';
const POOL_LABEL = '[postgres pool]';
const QUERY_STEP = 'a statement on the database failed';
// Not the config defaults (15000 and 10000). The session must show the env.
const STATEMENT_TIMEOUT_MS = '14000';
const IDLE_IN_TRANSACTION_TIMEOUT_MS = '9000';
const ADAPTER_POOL_SIZE = '4';

function pgError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, severity: 'ERROR' });
}

function statementOf(arg: unknown): string {
  if (typeof arg === 'string') return arg.trim().toUpperCase();
  if (typeof arg === 'object' && arg !== null) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text.trim().toUpperCase();
  }
  return '';
}

function redactedMessage(sqlstate: string): string {
  return `${QUERY_STEP}: ${sqlstate} (class ${sqlstate.slice(0, 2)})`;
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

function productionEnv(url: string, poolSize: string): NodeJS.ProcessEnv {
  return {
    DATA_STORE: 'postgres',
    POSTGRES_URL: url,
    POSTGRES_POOL_SIZE: poolSize,
    POSTGRES_STATEMENT_TIMEOUT_MS: STATEMENT_TIMEOUT_MS,
    POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    NODE_ENV: 'test',
  };
}

function openProductionPool(env: NodeJS.ProcessEnv): pg.Pool {
  const pool = createPostgresPool(env);
  if (pool === null)
    throw new Error('DATA_STORE=postgres did not build a pool');
  return pool;
}

function closePool(pool: pg.Pool | undefined): void {
  if (pool === undefined) return;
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

interface ConflictCause {
  kind?: unknown;
  originalCode?: unknown;
  originalMessage?: unknown;
}

/**
 * The error the retry reader sees for a real 40001 or 40P01 on this pool:
 * Prisma's `P2010`, with the SQLSTATE on `meta.driverAdapterError.cause`.
 */
function expectProductionConflict(error: unknown, sqlstate: string): void {
  const known = error as {
    name?: unknown;
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: ConflictCause } };
  };
  expect(known.name).toBe('PrismaClientKnownRequestError');
  expect(known.code).toBe('P2010');
  expect(known.meta?.driverAdapterError?.cause).toEqual({
    kind: 'TransactionWriteConflict',
    originalCode: sqlstate,
    originalMessage: redactedMessage(sqlstate),
  });
}

describeLive(
  'shared transaction contract on the production Postgres pool (#6408 F9)',
  () => {
    jest.setTimeout(120_000);
    let server: LocalServer | undefined;
    let restoreTrust: (() => void) | undefined;
    let adapterPool: pg.Pool | undefined;
    let reads: pg.Pool | undefined;
    let user = '';
    let database = '';
    let host = '';
    let commitFailures = 0;

    beforeAll(async () => {
      generatePrismaClient();
      server = await startLocalServer(
        process.env.PG18_BIN ?? '/opt/homebrew/opt/postgresql@18/bin',
      );
      const parsed = new URL(server.url);
      const certificatePath = parsed.searchParams.get('sslrootcert');
      if (certificatePath === null) {
        throw new Error('the throwaway server has no certificate');
      }
      restoreTrust = trustCertificate(readFileSync(certificatePath));
      user = decodeURIComponent(parsed.username);
      database = decodeURIComponent(parsed.pathname.slice(1));
      host = parsed.hostname;
      const url = postgresUrl({
        host,
        port: Number(parsed.port),
        user,
        password: decodeURIComponent(parsed.password),
        database,
      });
      adapterPool = openProductionPool(productionEnv(url, ADAPTER_POOL_SIZE));
      reads = openProductionPool(productionEnv(url, '1'));
      await reads.query(`CREATE SCHEMA ${SCHEMA}`);
      await reads.query(
        `CREATE TABLE ${SCHEMA}.${TABLE} (
           key text NOT NULL,
           value integer NOT NULL DEFAULT 0,
           CONSTRAINT txf9_uniq_key UNIQUE (key)
         )`,
      );
      const pool = adapterPool;
      const connect = pool.connect.bind(pool);
      const hooked = new WeakSet<object>();
      // The planned COMMIT failure is the only test that needs this hook.
      // Assign it on the physical client, and only while a failure is pending,
      // so the adapter's own query wrapper stays the one production runs.
      pool.connect = (async () => {
        const client = await connect();
        if (commitFailures === 0 || hooked.has(client)) return client;
        hooked.add(client);
        const query = client.query.bind(client);
        client.query = (async (...args: unknown[]) => {
          if (statementOf(args[0]) === 'COMMIT' && commitFailures > 0) {
            commitFailures -= 1;
            // The transaction is still open: Prisma only releases the
            // connection when COMMIT fails, so undo it here first.
            await (query as (text: string) => Promise<unknown>)('ROLLBACK');
            throw pgError('planned commit conflict', '40001');
          }
          return (query as (...a: unknown[]) => unknown)(...args);
        }) as typeof client.query;
        return client;
      }) as pg.Pool['connect'];
    });

    afterAll(async () => {
      restoreTrust?.();
      closePool(adapterPool);
      closePool(reads);
      await server?.stop();
    });

    beforeEach(() => {
      commitFailures = 0;
    });

    const table = () => `${SCHEMA}.${TABLE}`;
    const sql = (tx: TransactionToken, text: string, ...values: unknown[]) =>
      postgresClientOf(tx).$queryRawUnsafe<Record<string, unknown>[]>(
        text,
        ...values,
      );

    const insertGuarded = async (tx: TransactionToken, key: string) => {
      try {
        await sql(
          tx,
          `INSERT INTO ${table()} (key, value) VALUES ($1, 0)`,
          key,
        );
      } catch (error) {
        if (isPostgresUniqueViolation(error)) {
          throw postgresDuplicateIn(tx, error);
        }
        throw error;
      }
    };

    function port(): PostgresTransactionAdapter {
      const pool = adapterPool;
      if (pool === undefined)
        throw new Error('the production pool is not open');
      return new PostgresTransactionAdapter(pool);
    }

    async function committedValue(key: string): Promise<number | null> {
      const pool = reads;
      if (pool === undefined) throw new Error('the read pool is not open');
      const result = await pool.query(
        `SELECT value FROM ${table()} WHERE key = $1`,
        [key],
      );
      return result.rows.length > 0 ? Number(result.rows[0].value) : null;
    }

    it('prints the production pool label, which a test-support pool does not', () => {
      expect(inspect(adapterPool)).toBe(POOL_LABEL);
      expect(JSON.stringify(adapterPool)).toBe(JSON.stringify(POOL_LABEL));
    });

    it('keeps pg severity on a statement error and prints no user, database or host', async () => {
      const pool = adapterPool;
      if (pool === undefined)
        throw new Error('the production pool is not open');
      const marker = 'zz_f9_marker_9f3e';
      const client = await pool.connect();
      let caught: unknown;
      try {
        await client.query(
          `DO $$ BEGIN RAISE EXCEPTION '${marker}' USING ERRCODE = '40001'; END $$`,
        );
      } catch (error) {
        caught = error;
      } finally {
        client.release();
      }
      const failed = caught as {
        code?: string;
        severity?: string;
        message?: string;
      };
      expect(failed.code).toBe('40001');
      expect(failed.severity).toBe('ERROR');
      expect(failed.message).toBe(redactedMessage('40001'));
      expect(failed.message).not.toContain(user);
      expect(failed.message).not.toContain(database);
      expect(failed.message).not.toContain(host);
      const text = inspect(caught, { depth: 4 });
      expect(text).not.toContain(user);
      expect(text).not.toContain(host);
      expect(text).not.toContain(marker);
    });

    it('sets statement_timeout and idle_in_transaction_session_timeout from the env', async () => {
      const pool = adapterPool;
      if (pool === undefined)
        throw new Error('the production pool is not open');
      const client = await pool.connect();
      try {
        const result = await client.query<{ name: string; setting: string }>(
          `SELECT name, setting FROM pg_settings WHERE name = ANY($1::text[])`,
          [['statement_timeout', 'idle_in_transaction_session_timeout']],
        );
        const byName = new Map(
          result.rows.map((row) => [row.name, row.setting]),
        );
        expect(byName.get('statement_timeout')).toBe(STATEMENT_TIMEOUT_MS);
        expect(byName.get('idle_in_transaction_session_timeout')).toBe(
          IDLE_IN_TRANSACTION_TIMEOUT_MS,
        );
      } finally {
        client.release();
      }
    });

    describeTransactionContract('PostgreSQL production pool', () => ({
      port,
      insert: async (tx, key) => {
        await sql(
          tx,
          `INSERT INTO ${table()} (key, value) VALUES ($1, 0)`,
          key,
        );
      },
      insertGuarded,
      insertIfAbsent: async (tx, key) => {
        const rows = await sql(
          tx,
          `INSERT INTO ${table()} (key, value) VALUES ($1, 0)
           ON CONFLICT (key) DO NOTHING
           RETURNING key`,
          key,
        );
        return rows.length === 1 ? 'inserted' : 'exists';
      },
      readForUpdate: async (tx, key) => {
        const rows = await sql(
          tx,
          `SELECT value FROM ${table()} WHERE key = $1 FOR UPDATE`,
          key,
        );
        if (rows.length === 0) {
          throw new Error(`missing tx contract row for ${key}`);
        }
        return Number(rows[0].value);
      },
      writeValue: async (tx, key, value) => {
        await sql(
          tx,
          `UPDATE ${table()} SET value = $1 WHERE key = $2`,
          value,
          key,
        );
      },
      committed: async (key) => {
        const pool = reads;
        if (pool === undefined) throw new Error('the read pool is not open');
        const result = await pool.query(
          `SELECT count(*)::int AS n FROM ${table()} WHERE key = $1`,
          [key],
        );
        return result.rows[0].n as number;
      },
      committedValue,
      transientError: () => pgError('planned serialization failure', '40001'),
      nonTransientError: () => pgError('planned check violation', '23514'),
      failNextCommit: () => {
        commitFailures = 1;
      },
    }));

    it('runs the callback again once after a real serialization failure, and commits 11', async () => {
      const pool = reads;
      if (pool === undefined) throw new Error('the read pool is not open');
      await pool.query(
        `INSERT INTO ${table()} (key, value) VALUES ('real-40001', 0)`,
      );
      const txPort = port();
      let aRead!: () => void;
      const aHasRead = new Promise<void>((resolve) => {
        aRead = resolve;
      });
      let bCommitted!: () => void;
      const bHasCommitted = new Promise<void>((resolve) => {
        bCommitted = resolve;
      });
      const read = async (tx: TransactionToken) =>
        Number(
          (
            await sql(
              tx,
              `SELECT value FROM ${table()} WHERE key = 'real-40001'`,
            )
          )[0].value,
        );
      let aRuns = 0;
      let firstError: unknown;
      const a = txPort.run(async (tx) => {
        aRuns += 1;
        const value = await read(tx);
        if (aRuns === 1) {
          aRead();
          await bHasCommitted;
        }
        try {
          await sql(
            tx,
            `UPDATE ${table()} SET value = $1 WHERE key = 'real-40001'`,
            value + 1,
          );
        } catch (error) {
          firstError ??= error;
          throw error;
        }
      });
      const b = txPort
        .run(async (tx) => {
          await aHasRead;
          await sql(
            tx,
            `UPDATE ${table()} SET value = $1 WHERE key = 'real-40001'`,
            (await read(tx)) + 10,
          );
        })
        .then(bCommitted);
      await Promise.all([a, b]);
      expectProductionConflict(firstError, '40001');
      expect(aRuns).toBe(2);
      expect(await committedValue('real-40001')).toBe(11);
    });

    it('runs the callback again once after a real deadlock, and commits both rows', async () => {
      const pool = reads;
      if (pool === undefined) throw new Error('the read pool is not open');
      await pool.query(
        `INSERT INTO ${table()} (key) VALUES ('dead-1'), ('dead-2')`,
      );
      const txPort = port();
      const lock = (tx: TransactionToken, key: string) =>
        sql(tx, `SELECT key FROM ${table()} WHERE key = $1 FOR UPDATE`, key);
      const gate = () => {
        let open!: () => void;
        const opened = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { open, opened };
      };
      const aLocked = gate();
      const bLocked = gate();
      const done = { a: gate(), b: gate() };
      const errors: unknown[] = [];
      let reruns = 0;
      let runs = 0;
      const crossing = (
        name: 'a' | 'b',
        other: 'a' | 'b',
        first: string,
        second: string,
        mine: ReturnType<typeof gate>,
        theirs: ReturnType<typeof gate>,
      ) => {
        let attempt = 0;
        return txPort
          .run(async (tx) => {
            attempt += 1;
            runs += 1;
            await sql(
              tx,
              `SELECT set_config('deadlock_timeout', '50ms', true)`,
            );
            try {
              await lock(tx, first);
              if (attempt === 1) {
                mine.open();
                await theirs.opened;
              }
              await lock(tx, second);
              if (attempt > 1) reruns += 1;
              await sql(
                tx,
                `UPDATE ${table()} SET value = 1 WHERE key = $1`,
                first,
              );
            } catch (error) {
              errors.push(error);
              // Wait here, before the retry opens its transaction. The
              // adapter can take the REPEATABLE READ snapshot with its own
              // statement before this callback runs, so a wait at the top of
              // the re-run does not order that snapshot. This attempt is
              // already aborted, and its locks are gone.
              if (attempt === 1) await done[other].opened;
              throw error;
            }
          })
          .then(() => {
            done[name].open();
          });
      };
      await Promise.all([
        crossing('a', 'b', 'dead-1', 'dead-2', aLocked, bLocked),
        crossing('b', 'a', 'dead-2', 'dead-1', bLocked, aLocked),
      ]);
      expect(errors).toHaveLength(1);
      expectProductionConflict(errors[0], '40P01');
      expect(runs).toBe(3);
      expect(reruns).toBe(1);
      expect(await committedValue('dead-1')).toBe(1);
      expect(await committedValue('dead-2')).toBe(1);
    });
  },
);
