import type { ClientSession, Connection } from 'mongoose';
import pg from 'pg';
import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { DuplicateKeyError } from '../duplicate-key.error';
import type { TransactionToken } from '../transaction.port';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from '../transaction.mongo.adapter';
import { generatePrismaClient } from './generate-prisma-client';
import { sqlStateOf } from './transaction-retry';
import {
  LOCK_TIMEOUT,
  MAX_ATTEMPTS,
  ROLLBACK_BOUND_MS,
  TRANSACTION_MAX_WAIT_MS,
  TRANSACTION_TIMEOUT_MS,
  PostgresTransactionAdapter,
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
  setPostgresTransactionTextGuardForTests,
  type PostgresTransactionClient,
} from './transaction.postgres.adapter';

/**
 * What the shared contract does not pin: Prisma's three error shapes, the
 * lock timeout, Prisma's own timers, a client kept after run, and a
 * connection that dies mid-run. Throwaway PostgreSQL 18.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[transaction postgres adapter spec] skipped: ${skipReason}`);
}

const TABLE = 'tx_adapter_rows';
const LEDGER = 'tx_adapter_ledger';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plainPools: pg.Pool[] = [];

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

function rawStatement(sqlstate: string): Error {
  const driver = new Error('driver');
  (driver as { cause?: unknown }).cause = { originalCode: sqlstate };
  return Object.assign(new Error('Raw query failed'), {
    code: 'P2010',
    meta: { driverAdapterError: driver },
  });
}

function modelQuery(sqlstate: string): Error {
  const driver = new Error('driver');
  (driver as { cause?: unknown }).cause = { originalCode: sqlstate };
  return Object.assign(new Error('write conflict'), {
    code: 'P2034',
    meta: { driverAdapterError: driver },
  });
}

function bareCommit(sqlstate: string): Error {
  return Object.assign(new Error('TransactionWriteConflict'), {
    cause: { originalCode: sqlstate, kind: 'TransactionWriteConflict' },
  });
}

const checkedOut = (pool: Pool) => pool.totalCount - pool.idleCount;

describePostgres('PostgresTransactionAdapter (#6408)', () => {
  jest.setTimeout(180_000);
  let server: TestPostgres;
  let schema: string;
  let reads: Pool;

  beforeAll(async () => {
    generatePrismaClient();
    server = await startTestPostgres();
    schema = await server.createSchema('txad');
    reads = server.newPool(2);
    await reads.query(
      `CREATE TABLE "${schema}".${TABLE} (
         key text NOT NULL,
         value integer NOT NULL DEFAULT 0,
         CONSTRAINT uniq_key UNIQUE (key)
       )`,
    );
    await reads.query(
      `CREATE TABLE "${schema}".${LEDGER} (
         account text NOT NULL,
         amount integer NOT NULL
       )`,
    );
  });

  afterAll(async () => {
    for (const pool of plainPools) {
      const clients =
        (
          pool as unknown as {
            _clients?: Array<{
              connection?: { stream?: { destroy(): void } };
            }>;
          }
        )._clients ?? [];
      for (const client of clients) {
        try {
          client.connection?.stream?.destroy();
        } catch {
          // Already closed.
        }
      }
      await pool.end().catch(() => undefined);
    }
    await server?.stop();
  });

  const table = () => `"${schema}".${TABLE}`;
  const q = (tx: TransactionToken, text: string, ...values: unknown[]) =>
    postgresClientOf(tx).$queryRawUnsafe<Record<string, unknown>[]>(
      text,
      ...values,
    );
  const insert = (tx: TransactionToken, key: string, value = 0) =>
    q(tx, `INSERT INTO ${table()} (key, value) VALUES ($1, $2)`, key, value);
  const count = async (key: string) => {
    const result = await reads.query(
      `SELECT count(*)::int AS n FROM ${table()} WHERE key = $1`,
      [key],
    );
    return result.rows[0].n as number;
  };
  const valueOf = async (key: string) => {
    const result = await reads.query(
      `SELECT value FROM ${table()} WHERE key = $1`,
      [key],
    );
    return Number(result.rows[0].value);
  };
  const countLedger = async (account: string) => {
    const result = await reads.query(
      `SELECT count(*)::int AS n FROM "${schema}".${LEDGER} WHERE account = $1`,
      [account],
    );
    return result.rows[0].n as number;
  };
  const plainPool = (max: number): Pool => {
    const options: pg.PoolConfig = { ...reads.options, max };
    delete options.Client;
    const pool = new pg.Pool(options);
    pool.on('error', () => undefined);
    plainPools.push(pool);
    return pool;
  };
  const loseCommitReply = (pool: Pool): void => {
    const connect = pool.connect.bind(pool);
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client);
      client.query = ((...args: unknown[]) => {
        if (statementOf(args[0]) !== 'COMMIT') {
          return (query as (...a: unknown[]) => unknown)(...args);
        }
        const stream = (
          client as unknown as {
            connection: { stream: { pause(): void; destroy(): void } };
          }
        ).connection.stream;
        stream.pause();
        const pending = (query as (...a: unknown[]) => unknown)(...args);
        setTimeout(() => stream.destroy(), 300);
        return pending;
      }) as typeof client.query;
      return client;
    }) as Pool['connect'];
  };

  it('runs fn at repeatable read', async () => {
    const port = new PostgresTransactionAdapter(server.newPool(1));
    const level = await port.run(async (tx) => {
      const rows = await q(tx, 'SHOW transaction_isolation');
      return rows[0].transaction_isolation;
    });
    expect(level).toBe('repeatable read');
    expect(LOCK_TIMEOUT).toBe('6s');
    expect(TRANSACTION_MAX_WAIT_MS).toBeGreaterThanOrEqual(2_000);
    expect(TRANSACTION_MAX_WAIT_MS).toBeLessThan(15_000);
    expect(TRANSACTION_TIMEOUT_MS).toBeGreaterThan(6_000);
  });

  it('leaves no session source after a commit, a rollback and a retried run', async () => {
    const pool = server.newPool(1);
    const port = new PostgresTransactionAdapter(pool);
    await port.run(async (tx) => {
      await insert(tx, 'session-commit');
    });
    await expect(
      port.run(async (tx) => {
        await insert(tx, 'session-rollback');
        throw new Error('planned');
      }),
    ).rejects.toThrow('planned');
    let runs = 0;
    await port.run(async (tx) => {
      runs += 1;
      await insert(tx, 'session-retry');
      if (runs === 1) throw pgError('planned', '40001');
    });
    const client = await pool.connect();
    try {
      const level = await client.query(
        "SELECT source FROM pg_settings WHERE name = 'transaction_isolation'",
      );
      const lock = await client.query(
        "SELECT source FROM pg_settings WHERE name = 'lock_timeout'",
      );
      expect(level.rows[0].source).not.toBe('session');
      expect(lock.rows[0].source).not.toBe('session');
      expect(await count('session-commit')).toBe(1);
      expect(await count('session-rollback')).toBe(0);
      expect(await count('session-retry')).toBe(1);
    } finally {
      client.release();
    }
    expect(checkedOut(pool)).toBe(0);
  });

  describe('re-runs', () => {
    it.each([
      ['P2010', rawStatement],
      ['P2034', modelQuery],
      ['a bare COMMIT error', bareCommit],
    ] as const)(
      'runs fn again when %s carries 40001 or 40P01, and then commits once',
      async (name, make) => {
        const port = new PostgresTransactionAdapter(server.newPool(2));
        for (const code of ['40001', '40P01'] as const) {
          const key = `shape-${name}-${code}`;
          let runs = 0;
          const value = await port.run(async (tx) => {
            runs += 1;
            await insert(tx, key);
            if (runs === 1) throw make(code);
            return runs;
          });
          expect([runs, value]).toEqual([2, 2]);
          expect(await count(key)).toBe(1);
        }
      },
    );

    it('stops after MAX_ATTEMPTS and the last error reaches the caller', async () => {
      const pool = server.newPool(1);
      const port = new PostgresTransactionAdapter(pool);
      const errors: Error[] = [];
      const outcome = await port
        .run(async (tx) => {
          await insert(tx, 'bound');
          const error = bareCommit('40001');
          errors.push(error);
          throw error;
        })
        .catch((error: unknown) => error);
      expect(errors).toHaveLength(MAX_ATTEMPTS);
      expect(outcome).toBe(errors[MAX_ATTEMPTS - 1]);
      expect(await count('bound')).toBe(0);
      expect(checkedOut(pool)).toBe(0);
    });

    it('does not run fn again for a non-retryable error', async () => {
      const port = new PostgresTransactionAdapter(server.newPool(1));
      for (const code of ['23514', '55P03', '25P02']) {
        let runs = 0;
        await expect(
          port.run(async () => {
            runs += 1;
            throw pgError('planned', code);
          }),
        ).rejects.toMatchObject({ code });
        expect(runs).toBe(1);
      }
      let pipes = 0;
      await expect(
        port.run(async () => {
          pipes += 1;
          throw Object.assign(new Error('pipe'), { code: 'EPIPE' });
        }),
      ).rejects.toMatchObject({ code: 'EPIPE' });
      expect(pipes).toBe(1);
    });

    it('runs fn again after a real serialization failure', async () => {
      await reads.query(
        `INSERT INTO ${table()} (key, value) VALUES ('real-40001', 0)`,
      );
      const port = new PostgresTransactionAdapter(server.newPool(2));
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
            await q(tx, `SELECT value FROM ${table()} WHERE key = 'real-40001'`)
          )[0].value,
        );
      const write = (tx: TransactionToken, value: number) =>
        q(
          tx,
          `UPDATE ${table()} SET value = $1 WHERE key = 'real-40001'`,
          value,
        );
      let aRuns = 0;
      let firstError: unknown;
      const a = port.run(async (tx) => {
        aRuns += 1;
        const value = await read(tx);
        if (aRuns === 1) {
          aRead();
          await bHasCommitted;
        }
        try {
          await write(tx, value + 1);
        } catch (error) {
          firstError ??= error;
          throw error;
        }
      });
      const b = port
        .run(async (tx) => {
          await aHasRead;
          await write(tx, (await read(tx)) + 10);
        })
        .then(bCommitted);
      await Promise.all([a, b]);
      expect(sqlStateOf(firstError)).toBe('40001');
      expect(aRuns).toBe(2);
      expect(await valueOf('real-40001')).toBe(11);
    });

    it('runs fn again after a real deadlock', async () => {
      await reads.query(
        `INSERT INTO ${table()} (key) VALUES ('dead-1'), ('dead-2')`,
      );
      const port = new PostgresTransactionAdapter(server.newPool(2));
      const lock = (tx: TransactionToken, key: string) =>
        q(tx, `SELECT key FROM ${table()} WHERE key = $1 FOR UPDATE`, key);
      const gate = () => {
        let open!: () => void;
        const opened = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { open, opened };
      };
      const aLocked = gate();
      const bLocked = gate();
      const errors: unknown[] = [];
      let runs = 0;
      const crossing = (
        first: string,
        second: string,
        mine: ReturnType<typeof gate>,
        theirs: ReturnType<typeof gate>,
      ) => {
        let attempt = 0;
        return port.run(async (tx) => {
          attempt += 1;
          runs += 1;
          await q(tx, `SELECT set_config('deadlock_timeout', '50ms', true)`);
          try {
            await lock(tx, first);
            if (attempt === 1) {
              mine.open();
              await theirs.opened;
            }
            await lock(tx, second);
          } catch (error) {
            errors.push(error);
            throw error;
          }
        });
      };
      await Promise.all([
        crossing('dead-1', 'dead-2', aLocked, bLocked),
        crossing('dead-2', 'dead-1', bLocked, aLocked),
      ]);
      expect(errors).toHaveLength(1);
      expect(sqlStateOf(errors[0])).toBe('40P01');
      expect(runs).toBe(3);
    });

    it('does not run fn again when the connection is lost during COMMIT', async () => {
      const pool = server.newPool(1);
      const connect = pool.connect.bind(pool);
      pool.connect = (async () => {
        const client = await connect();
        const query = client.query.bind(client);
        client.query = ((...args: unknown[]) => {
          if (statementOf(args[0]) !== 'COMMIT') {
            return (query as (...a: unknown[]) => unknown)(...args);
          }
          const pid = (client as unknown as { processID: number }).processID;
          return reads
            .query('SELECT pg_terminate_backend($1)', [pid])
            .then(() => (query as (...a: unknown[]) => unknown)(...args));
        }) as typeof client.query;
        return client;
      }) as Pool['connect'];
      const port = new PostgresTransactionAdapter(pool);
      let runs = 0;
      await expect(
        port.run(async (tx) => {
          runs += 1;
          await insert(tx, 'lost-at-commit');
        }),
      ).rejects.toBeTruthy();
      expect(runs).toBe(1);
      expect(await count('lost-at-commit')).toBe(0);
      expect(checkedOut(pool)).toBe(0);
    });
  });

  describe('lock_timeout, timeout and maxWait', () => {
    it('stops a statement that waits on a row lock, and commits nothing', async () => {
      const pool = server.newPool(2);
      const holder = await pool.connect();
      try {
        await reads.query(
          `INSERT INTO ${table()} (key, value) VALUES ('lock-row', 1)`,
        );
        await holder.query('BEGIN');
        await holder.query(
          `SELECT value FROM ${table()} WHERE key = 'lock-row' FOR UPDATE`,
        );
        const port = new PostgresTransactionAdapter(pool);
        const started = Date.now();
        const outcome = await Promise.race([
          port
            .run(async (tx) => {
              await q(
                tx,
                `SELECT value FROM ${table()} WHERE key = 'lock-row' FOR UPDATE`,
              );
              return 'committed';
            })
            .then(
              (value) => value,
              (error: unknown) => error,
            ),
          sleep(9_000).then(() => 'still-waiting'),
        ]);
        expect(outcome).not.toBe('still-waiting');
        expect(outcome).not.toBe('committed');
        expect(sqlStateOf(outcome)).toBe('55P03');
        expect(Date.now() - started).toBeLessThan(9_000);
        expect(await count('lock-row')).toBe(1);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        holder.release();
      }
    });

    it('rejects with Prisma timeout when the transaction outlasts it, and returns the connection', async () => {
      const pool = server.newPool(1);
      const port = new PostgresTransactionAdapter(pool);
      const error = await port
        .run(async (tx) => {
          await insert(tx, 'timeout-row');
          await sleep(TRANSACTION_TIMEOUT_MS + 500);
          await q(tx, 'SELECT 1');
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/timeout/i);
      expect((error as Error).message).toContain(
        String(TRANSACTION_TIMEOUT_MS),
      );
      expect(await count('timeout-row')).toBe(0);
      expect(checkedOut(pool)).toBe(0);
      await pool.query('SELECT 1');
      expect(pool.waitingCount).toBe(0);
      expect(pool.idleCount).toBeGreaterThan(0);
    });

    it('rejects with maxWait when no connection is free, and the pool still serves a query', async () => {
      const pool = server.newPool(1);
      const holder = await pool.connect();
      const port = new PostgresTransactionAdapter(pool);
      const started = Date.now();
      await expect(port.run(async () => 'should not start')).rejects.toThrow(
        /Unable to start a transaction/,
      );
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThan(TRANSACTION_MAX_WAIT_MS - 50);
      expect(elapsed).toBeLessThan(TRANSACTION_MAX_WAIT_MS + 3_000);
      holder.release();
      await pool.query('SELECT 1');
      expect(checkedOut(pool)).toBe(0);
      expect(pool.waitingCount).toBe(0);
    });
  });

  describe('a client kept after run', () => {
    it('cannot write after a commit or a rollback, including inside a later run', async () => {
      const port = new PostgresTransactionAdapter(server.newPool(1));
      let afterCommit!: PostgresTransactionClient;
      await port.run(async (tx) => {
        afterCommit = postgresClientOf(tx);
        await afterCommit.$executeRawUnsafe(
          `INSERT INTO ${table()} (key, value) VALUES ('held-commit', 0)`,
        );
      });
      expect(() =>
        afterCommit.$executeRawUnsafe(
          `INSERT INTO ${table()} (key, value) VALUES ('held-commit-after', 0)`,
        ),
      ).toThrow('the Postgres transaction has ended');
      expect(await count('held-commit')).toBe(1);
      expect(await count('held-commit-after')).toBe(0);

      let afterRollback!: PostgresTransactionClient;
      await expect(
        port.run(async (tx) => {
          afterRollback = postgresClientOf(tx);
          await afterRollback.$executeRawUnsafe(
            `INSERT INTO ${table()} (key, value) VALUES ('held-rollback', 0)`,
          );
          throw new Error('planned');
        }),
      ).rejects.toThrow('planned');
      expect(() =>
        afterRollback.$executeRawUnsafe(
          `INSERT INTO ${table()} (key, value) VALUES ('held-rollback-after', 0)`,
        ),
      ).toThrow('the Postgres transaction has ended');
      expect(await count('held-rollback')).toBe(0);
      expect(await count('held-rollback-after')).toBe(0);

      await port.run(async () => {
        expect(() =>
          afterCommit.$executeRawUnsafe(
            `INSERT INTO ${table()} (key, value) VALUES ('held-other-run', 0)`,
          ),
        ).toThrow('the Postgres transaction has ended');
      });
      expect(await count('held-other-run')).toBe(0);
    });

    it('refuses postgresClientOf on a token whose run has ended, and on another adapter token', async () => {
      const port = new PostgresTransactionAdapter(server.newPool(1));
      let kept!: TransactionToken;
      await port.run(async (tx) => {
        kept = tx;
        expect(Reflect.ownKeys(tx)).toEqual(['kind']);
      });
      expect(() => postgresClientOf(kept)).toThrow(
        'not a PostgreSQL transaction token',
      );
      expect(() => postgresClientOf({ kind: 'transaction-token' })).toThrow(
        'not a PostgreSQL transaction token',
      );
      const session = {
        withTransaction: async (work: () => Promise<unknown>) => work(),
        endSession: async () => undefined,
      } as unknown as ClientSession;
      let mongo!: TransactionToken;
      await new MongoTransactionAdapter({
        startSession: async () => session,
      } as unknown as Connection).run(async (tx) => {
        mongo = tx;
      });
      expect(() => postgresClientOf(mongo)).toThrow(
        'not a PostgreSQL transaction token',
      );
      await port.run(async (tx) => {
        expect(() => mongoSessionOf(tx)).toThrow(
          'not a MongoDB transaction token',
        );
      });
    });
  });

  describe('a connection that dies mid-run', () => {
    it('rejects run when the backend is terminated, and does not become an uncaught exception', async () => {
      const pool = server.newPool(1);
      const port = new PostgresTransactionAdapter(pool);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ready!: () => void;
      const readyP = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const uncaught: unknown[] = [];
      const onUncaught = (error: unknown) => uncaught.push(error);
      process.on('uncaughtException', onUncaught);
      process.on('unhandledRejection', onUncaught);
      try {
        let pid = 0;
        const outcome = port.run(async (tx) => {
          const rows = await q(tx, 'SELECT pg_backend_pid() AS pid');
          pid = Number(rows[0].pid);
          ready();
          await gate;
          return pid;
        });
        await readyP;
        await reads.query('SELECT pg_terminate_backend($1)', [pid]);
        const result = await Promise.race([
          outcome.then(
            () => 'committed',
            (error: unknown) => error,
          ),
          sleep(4_000).then(() => 'hung'),
        ]);
        expect(result).not.toBe('hung');
        expect(result).not.toBe('committed');
        expect(uncaught).toEqual([]);
        expect(checkedOut(pool)).toBe(0);
      } finally {
        release();
        process.off('uncaughtException', onUncaught);
        process.off('unhandledRejection', onUncaught);
      }
    });
  });

  describe('duplicates', () => {
    it('poisons the token on P2002, and again on a raw P2010 that carries 23505', async () => {
      const port = new PostgresTransactionAdapter(server.newPool(1));
      let later: unknown;
      await expect(
        port.run(async (tx) => {
          const error = Object.assign(new Error('unique'), { code: 'P2002' });
          expect(isPostgresUniqueViolation(error)).toBe(true);
          const duplicate = postgresDuplicateIn(tx, error);
          try {
            postgresClientOf(tx);
          } catch (caught) {
            later = caught;
          }
          throw duplicate;
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(later).toBeInstanceOf(DuplicateKeyError);

      await port.run((tx) => insert(tx, 'raw-23505'));
      const raw = await port
        .run((tx) => insert(tx, 'raw-23505'))
        .catch((error: unknown) => error);
      expect(raw).toBeInstanceOf(DuplicateKeyError);
      expect(sqlStateOf((raw as DuplicateKeyError).cause)).toBe('23505');
      let shaped = 0;
      const shapedError = await port
        .run(async (tx) => {
          shaped += 1;
          await insert(tx, 'synthetic-23505');
          throw rawStatement('23505');
        })
        .catch((error: unknown) => error);
      expect(shapedError).toBeInstanceOf(DuplicateKeyError);
      expect(shaped).toBe(1);
      expect(await count('synthetic-23505')).toBe(0);
    });

    it('ends with the duplicate when the connection fails after it, and turns 25P02 into the duplicate', async () => {
      const port = new PostgresTransactionAdapter(server.newPool(1));
      const failures = [
        Object.assign(new Error('pipe'), { code: 'EPIPE' }),
        Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        new Error('Connection terminated unexpectedly'),
        Object.assign(
          new Error('Unable to start a transaction in the given time.'),
          { code: 'P2028' },
        ),
      ];
      for (const failure of failures) {
        let runs = 0;
        let stored: unknown;
        const outcome = await port
          .run(async (tx) => {
            runs += 1;
            stored = postgresDuplicateIn(tx, new Error('duplicate'));
            throw failure;
          })
          .catch((error: unknown) => error);
        expect(outcome).toBe(stored);
        expect(outcome).toBeInstanceOf(DuplicateKeyError);
        expect(runs).toBe(1);
      }

      let runs = 0;
      let stored: unknown;
      const after = await port
        .run(async (tx) => {
          runs += 1;
          stored = postgresDuplicateIn(tx, new Error('duplicate'));
          throw pgError('aborted', '25P02');
        })
        .catch((error: unknown) => error);
      expect(after).toBe(stored);
      expect(runs).toBe(1);

      runs = 0;
      const own = new Error('planned');
      const reached = await port
        .run(async (tx) => {
          runs += 1;
          postgresDuplicateIn(tx, new Error('duplicate'));
          throw own;
        })
        .catch((error: unknown) => error);
      expect(reached).toBe(own);
      expect(runs).toBe(1);
    });
  });

  it('bounds a ROLLBACK that never answers and commits nothing', async () => {
    const pool = server.newPool(1);
    const connect = pool.connect.bind(pool);
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client);
      client.query = ((...args: unknown[]) => {
        if (statementOf(args[0]) === 'ROLLBACK') {
          return new Promise((_resolve, reject) => {
            client.on('error', reject);
            client.on('end', () => reject(new Error('ended')));
          });
        }
        return (query as (...a: unknown[]) => unknown)(...args);
      }) as typeof client.query;
      return client;
    }) as Pool['connect'];
    const port = new PostgresTransactionAdapter(pool);
    const started = Date.now();
    const outcome = await Promise.race([
      port
        .run(async (tx) => {
          await insert(tx, 'rollback-hang');
          throw new Error('planned');
        })
        .then(
          () => 'committed',
          (error: unknown) => error,
        ),
      sleep(ROLLBACK_BOUND_MS + 2_000).then(() => 'hung'),
    ]);
    expect(outcome).not.toBe('hung');
    expect(outcome).not.toBe('committed');
    expect(Date.now() - started).toBeLessThan(ROLLBACK_BOUND_MS + 2_000);
    expect(await count('rollback-hang')).toBe(0);
    expect(checkedOut(pool)).toBe(0);
  });

  it('does not run fn again when COMMIT was sent and its reply was lost', async () => {
    const cases: Array<{
      name: string;
      pool: Pool;
      write: (tx: TransactionToken) => Promise<unknown>;
      rows: () => Promise<number>;
    }> = [
      {
        name: 'plain-ledger',
        pool: plainPool(1),
        write: (tx) =>
          q(
            tx,
            `INSERT INTO "${schema}".${LEDGER} (account, amount) VALUES ('plain-ledger', 100)`,
          ),
        rows: () => countLedger('plain-ledger'),
      },
      {
        name: 'helper-unique',
        pool: server.newPool(1),
        write: (tx) => insert(tx, 'commit-reply-lost'),
        rows: () => count('commit-reply-lost'),
      },
      {
        name: 'helper-ledger',
        pool: server.newPool(1),
        write: (tx) =>
          q(
            tx,
            `INSERT INTO "${schema}".${LEDGER} (account, amount) VALUES ('helper-ledger', 100)`,
          ),
        rows: () => countLedger('helper-ledger'),
      },
    ];
    for (const item of cases) {
      loseCommitReply(item.pool);
      const port = new PostgresTransactionAdapter(item.pool);
      let runs = 0;
      const outcome = await port
        .run(async (tx) => {
          runs += 1;
          await item.write(tx);
          return 'value';
        })
        .then(
          (value) => value,
          (error: unknown) => error,
        );
      await sleep(200);
      expect({ name: item.name, outcome, runs }).toMatchObject({
        name: item.name,
        runs: 1,
      });
      expect(outcome).not.toBe('value');
      expect(runs).toBe(1);
      expect(await item.rows()).toBe(1);
      expect(checkedOut(item.pool)).toBe(0);
    }
  });

  it('serves a burst on a pool of 10 without a maxWait refusal', async () => {
    const pool = server.newPool(10);
    const port = new PostgresTransactionAdapter(pool);
    await Promise.all(
      Array.from({ length: 10 }, () =>
        port.run((tx) =>
          postgresClientOf(tx).$executeRawUnsafe('SELECT pg_sleep(0.05)'),
        ),
      ),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () =>
        port.run((tx) =>
          postgresClientOf(tx).$executeRawUnsafe('SELECT pg_sleep(0.2)'),
        ),
      ),
    );
    const refused = results.flatMap((result) =>
      result.status === 'rejected'
        ? [String((result.reason as Error).message).slice(0, 120)]
        : [],
    );
    expect(refused).toEqual([]);
  });

  it('bounds a ROLLBACK that never answers on a reused connection', async () => {
    const pool = server.newPool(1);
    let pauseRollback = false;
    const connect = pool.connect.bind(pool);
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client);
      client.query = ((...args: unknown[]) => {
        if (pauseRollback && statementOf(args[0]) === 'ROLLBACK') {
          pauseRollback = false;
          const stream = (
            client as unknown as {
              connection: { stream: { pause(): void; destroy(): void } };
            }
          ).connection.stream;
          stream.pause();
        }
        return (query as (...a: unknown[]) => unknown)(...args);
      }) as typeof client.query;
      return client;
    }) as Pool['connect'];
    const port = new PostgresTransactionAdapter(pool);
    await port.run((tx) => insert(tx, 'rollback-reuse-warm'));
    pauseRollback = true;
    const started = Date.now();
    await expect(
      port.run(async (tx) => {
        await insert(tx, 'rollback-reuse-open');
        throw new Error('planned');
      }),
    ).rejects.toBeTruthy();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThan(ROLLBACK_BOUND_MS - 500);
    expect(elapsed).toBeLessThan(ROLLBACK_BOUND_MS + 1_500);
    expect(await count('rollback-reuse-open')).toBe(0);
    const thirdStarted = Date.now();
    await port.run((tx) => insert(tx, 'rollback-reuse-next'));
    expect(Date.now() - thirdStarted).toBeLessThan(2_000);
    expect(await count('rollback-reuse-warm')).toBe(1);
    expect(await count('rollback-reuse-next')).toBe(1);
    expect(checkedOut(pool)).toBe(0);
  });

  it('returns the committed value when the COMMIT reply arrived before a FATAL', async () => {
    const pool = plainPool(1);
    const connect = pool.connect.bind(pool);
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client);
      client.query = ((...args: unknown[]) => {
        const pending = (query as (...a: unknown[]) => unknown)(...args);
        if (statementOf(args[0]) === 'COMMIT') {
          Promise.resolve(pending).then(
            () => {
              client.emit(
                'error',
                Object.assign(
                  new Error(
                    'terminating connection due to administrator command',
                  ),
                  { code: '57P01', severity: 'FATAL' },
                ),
              );
            },
            () => undefined,
          );
        }
        return pending;
      }) as typeof client.query;
      return client;
    }) as Pool['connect'];
    const port = new PostgresTransactionAdapter(pool);
    let runs = 0;
    const value = await port.run(async (tx) => {
      runs += 1;
      await insert(tx, 'commit-then-fatal');
      return 'committed-value';
    });
    expect(value).toBe('committed-value');
    expect(runs).toBe(1);
    expect(await count('commit-then-fatal')).toBe(1);
  });

  it('refuses a COMMIT sent through postgresClientOf and commits nothing', async () => {
    const pool = plainPool(1);
    const port = new PostgresTransactionAdapter(pool);
    let runs = 0;
    await expect(
      port.run(async (tx) => {
        runs += 1;
        await insert(tx, 'control-before');
        await postgresClientOf(tx).$executeRawUnsafe('COMMIT');
        await insert(tx, 'control-after');
        throw new Error('planned');
      }),
    ).rejects.toThrow(/must not commit/);
    expect(runs).toBe(1);
    expect(await count('control-before')).toBe(0);
    expect(await count('control-after')).toBe(0);
  });

  describe('a callback cannot end the transaction or set a session value', () => {
    afterEach(() => {
      setPostgresTransactionTextGuardForTests(true);
    });

    const refuse = async (
      key: string,
      send: (tx: TransactionToken) => Promise<unknown>,
      message: RegExp,
    ) => {
      const port = new PostgresTransactionAdapter(plainPool(1));
      await expect(
        port.run(async (tx) => {
          await insert(tx, `${key}-before`);
          await send(tx);
          await insert(tx, `${key}-after`);
          throw new Error('planned');
        }),
      ).rejects.toThrow(message);
      expect(await count(`${key}-before`)).toBe(0);
      expect(await count(`${key}-after`)).toBe(0);
    };

    it('refuses a tagged-template COMMIT and commits nothing', async () => {
      await refuse(
        'tpl-commit',
        (tx) => postgresClientOf(tx).$executeRaw`COMMIT`,
        /must not commit/,
      );
    });

    it('refuses a tagged-template ROLLBACK and commits nothing', async () => {
      await refuse(
        'tpl-rollback',
        (tx) => postgresClientOf(tx).$queryRaw`ROLLBACK`,
        /must not commit/,
      );
    });

    it('refuses a COMMIT after another statement and commits nothing', async () => {
      await refuse(
        'semi-commit',
        (tx) => postgresClientOf(tx).$executeRawUnsafe('SELECT 1; COMMIT'),
        /must not commit/,
      );
    });

    it('refuses a COMMIT hidden by a leading comment and commits nothing', async () => {
      await refuse(
        'comment-commit',
        (tx) => postgresClientOf(tx).$executeRawUnsafe('/* x */ COMMIT'),
        /must not commit/,
      );
    });

    it('refuses a nested $transaction and commits nothing', async () => {
      await refuse(
        'nested-tx',
        (tx) =>
          postgresClientOf(tx).$transaction(
            async (inner) => {
              await inner.$executeRawUnsafe('COMMIT');
            },
            { maxWait: 2_000, timeout: 5_000 },
          ),
        /nested transaction/,
      );
    });

    it('refuses set_config with false and leaves the session lock_timeout unchanged', async () => {
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      await expect(
        port.run(async (tx) => {
          await insert(tx, 'setcfg-before');
          await postgresClientOf(tx).$queryRawUnsafe(
            "SELECT set_config('lock_timeout', '1234ms', false)",
          );
          await insert(tx, 'setcfg-after');
          return 'applied';
        }),
      ).rejects.toThrow(/session parameter/);
      expect(await count('setcfg-before')).toBe(0);
      expect(await count('setcfg-after')).toBe(0);
      const client = await pool.connect();
      try {
        const shown = await client.query('SHOW lock_timeout');
        expect(shown.rows[0].lock_timeout).not.toBe('1234ms');
        const source = await client.query(
          "SELECT source FROM pg_settings WHERE name = 'lock_timeout'",
        );
        expect(source.rows[0].source).not.toBe('session');
      } finally {
        client.release();
      }
    });

    it('refuses a session SET and leaves the session lock_timeout unchanged', async () => {
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      await expect(
        port.run(async (tx) => {
          await insert(tx, 'session-set-before');
          await postgresClientOf(tx).$executeRawUnsafe(
            "SET lock_timeout = '2345ms'",
          );
          await insert(tx, 'session-set-after');
          return 'applied';
        }),
      ).rejects.toThrow(/session parameter/);
      expect(await count('session-set-before')).toBe(0);
      expect(await count('session-set-after')).toBe(0);
      const client = await pool.connect();
      try {
        const shown = await client.query('SHOW lock_timeout');
        expect(shown.rows[0].lock_timeout).not.toBe('2345ms');
        const source = await client.query(
          "SELECT source FROM pg_settings WHERE name = 'lock_timeout'",
        );
        expect(source.rows[0].source).not.toBe('session');
      } finally {
        client.release();
      }
    });

    it('refuses RESET and commits nothing', async () => {
      await refuse(
        'reset-lock',
        (tx) => postgresClientOf(tx).$executeRawUnsafe('RESET lock_timeout'),
        /session parameter/,
      );
    });

    it('rejects when the callback ends the transaction without the text guard', async () => {
      setPostgresTransactionTextGuardForTests(false);
      const port = new PostgresTransactionAdapter(plainPool(1));
      await expect(
        port.run(async (tx) => {
          await insert(tx, 'backstop-before');
          await postgresClientOf(tx).$executeRawUnsafe('COMMIT');
          await insert(tx, 'backstop-after');
          return 'slipped';
        }),
      ).rejects.toThrow(/ended inside the transaction function/);
    });

    it('allows SET LOCAL, a commit word inside a string or a name, and ON CONFLICT', async () => {
      const port = new PostgresTransactionAdapter(plainPool(1));
      await port.run(async (tx) => {
        await postgresClientOf(tx).$executeRawUnsafe(
          "SET LOCAL lock_timeout = '4s'",
        );
        await q(tx, "SELECT 'commit' AS word");
        await q(tx, 'SELECT 1 AS commit');
        await q(tx, "SELECT 'x; COMMIT' AS text");
        await q(
          tx,
          `INSERT INTO ${table()} (key, value) VALUES ('legit-conflict', 1)
           ON CONFLICT (key) DO NOTHING`,
        );
        await q(
          tx,
          `UPDATE ${table()} SET value = 2 WHERE key = 'legit-conflict'`,
        );
        await q(tx, `SELECT set_config('deadlock_timeout', '50ms', true)`);
      });
      expect(await count('legit-conflict')).toBe(1);
      expect(await valueOf('legit-conflict')).toBe(2);
    });
  });
});
