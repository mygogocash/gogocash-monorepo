import type { ClientSession, Connection } from 'mongoose';
import pg from 'pg';
import type { Pool } from 'pg';

import {
  externalPostgresConfigured,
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
import { pgRaw, pgSql } from './pg-sql';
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
 * connection that dies mid-run. Throwaway PostgreSQL 19.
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
  const plainPool = (max: number, extra: pg.PoolConfig = {}): Pool => {
    const options: pg.PoolConfig = { ...reads.options, max, ...extra };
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

  /**
   * #6408 N1b, from #6695's review: what a callback leaves behind when a
   * statement passes the text guard. The probes are the review's: S1 to S14
   * (session settings), E1 to E6 (transaction control), R1 (a hidden COMMIT
   * AND CHAIN, then a real 40001) and W2 (a swallowed statement error).
   */
  describe('what passes the text guard does not outlive the run', () => {
    const GUARD = /must not commit, roll back, or set a session parameter/;
    const ENDED = /ended inside the transaction function/;

    afterEach(() => {
      setPostgresTransactionTextGuardForTests(true);
    });

    /** The backend a pool hands out next, and what its session holds. */
    const sessionOf = async (pool: Pool) => {
      const client = await pool.connect();
      try {
        const { rows } = await client.query(
          `SELECT pg_backend_pid() AS pid,
                  current_setting('lock_timeout') AS lock_timeout,
                  current_setting('statement_timeout') AS statement_timeout,
                  coalesce(current_setting('local.foo', true), '') AS local_foo,
                  (SELECT coalesce(array_agg(name ORDER BY name), '{}')
                     FROM pg_settings WHERE source = 'session') AS from_session`,
        );
        return rows[0] as {
          pid: number;
          lock_timeout: string;
          statement_timeout: string;
          local_foo: string;
          from_session: string[];
        };
      } finally {
        client.release();
      }
    };
    const CLEAN = {
      lock_timeout: '0',
      statement_timeout: '0',
      local_foo: '',
      from_session: [],
    };

    /** The review's 14 spellings of a session setting, and the layer that stops each. */
    const SESSION_SPELLINGS: ReadonlyArray<{
      id: string;
      stoppedBy: 'guard' | 'reset';
      send: (client: PostgresTransactionClient) => Promise<unknown>;
    }> = [
      {
        id: 'S1',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRawUnsafe(
            `SELECT "set_config"('lock_timeout', '1301ms', false)`,
          ),
      },
      {
        id: 'S2',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRawUnsafe(
            `SELECT pg_catalog."set_config"('lock_timeout', '1302ms', false)`,
          ),
      },
      {
        id: 'S3',
        stoppedBy: 'guard',
        send: (c) =>
          c.$queryRawUnsafe(
            `SELECT set_config('lock_timeout', '1303ms', /* /* */ */ false)`,
          ),
      },
      {
        id: 'S4',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRawUnsafe(
            `SELECT set_config('lock_timeout', '1304ms', false::boolean)`,
          ),
      },
      {
        id: 'S5',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRawUnsafe(
            'SELECT set_config($1, $2, $3)',
            'lock_timeout',
            '1305ms',
            false,
          ),
      },
      {
        id: 'S6',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRaw`SELECT set_config('lock_timeout', '1306ms', ${false})`,
      },
      {
        id: 'S7',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRaw(
            pgSql`SELECT set_config('lock_timeout', '1307ms', ${false})`,
          ),
      },
      {
        id: 'S8',
        stoppedBy: 'reset',
        send: (c) =>
          c.$executeRawUnsafe(
            `DO $$ BEGIN PERFORM set_config('lock_timeout', '1308ms', false); END $$`,
          ),
      },
      {
        id: 'S9',
        stoppedBy: 'guard',
        send: (c) =>
          c.$executeRawUnsafe('SELECT 1; -- x\rSET lock_timeout = 1309'),
      },
      {
        id: 'S10',
        stoppedBy: 'guard',
        send: (c) =>
          c.$executeRawUnsafe(
            "SELECT N'\\'; SET lock_timeout = 1310; SELECT ''''",
          ),
      },
      {
        id: 'S11',
        stoppedBy: 'guard',
        send: (c) => c.$executeRaw`${pgRaw('SET lock_timeout = 1311')}`,
      },
      {
        id: 'S12',
        stoppedBy: 'guard',
        send: (c) => c.$executeRawUnsafe("SET local.foo = 'bar'"),
      },
      {
        id: 'S13',
        stoppedBy: 'guard',
        send: (c) => c.$executeRawUnsafe('\vSET lock_timeout = 1313'),
      },
      {
        id: 'S14',
        stoppedBy: 'reset',
        send: (c) =>
          c.$queryRawUnsafe(`SELECT set_config('lock_timeout', '1314ms', 'f')`),
      },
    ];

    /** One run that sends `send` between two inserts and returns. */
    const runSpelling = async (
      pool: Pool,
      port: PostgresTransactionAdapter,
      key: string,
      send: (client: PostgresTransactionClient) => Promise<unknown>,
    ) => {
      let pidInside = 0;
      const outcome = await port
        .run(async (tx) => {
          const rows = await q(tx, 'SELECT pg_backend_pid() AS pid');
          pidInside = Number(rows[0].pid);
          await insert(tx, `${key}-before`);
          await send(postgresClientOf(tx));
          await insert(tx, `${key}-after`);
          return 'applied';
        })
        .then(
          (value) => value,
          (error: unknown) =>
            error instanceof Error ? error.message : String(error),
        );
      const { pid, ...session } = await sessionOf(pool);
      return {
        outcome,
        committed: [await count(`${key}-before`), await count(`${key}-after`)],
        sameBackend: pid === pidInside,
        ...session,
      };
    };

    it('with the text guard off, none of the 14 session spellings outlives a committed run', async () => {
      setPostgresTransactionTextGuardForTests(false);
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      for (const { id, send } of SESSION_SPELLINGS) {
        expect({
          id,
          ...(await runSpelling(pool, port, `${id}-off`, send)),
        }).toEqual({
          id,
          outcome: 'applied',
          committed: [1, 1],
          sameBackend: true,
          ...CLEAN,
        });
      }
    });

    it('with the text guard on, the guard refuses six spellings and the reset clears the other eight', async () => {
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      for (const { id, stoppedBy, send } of SESSION_SPELLINGS) {
        const refused = stoppedBy === 'guard';
        expect({
          id,
          ...(await runSpelling(pool, port, `${id}-on`, send)),
        }).toEqual({
          id,
          outcome: refused ? expect.stringMatching(GUARD) : 'applied',
          committed: refused ? [0, 0] : [1, 1],
          sameBackend: true,
          ...CLEAN,
        });
      }
    });

    /**
     * What each form leaves committed: the server's reports catch the bypass,
     * they do not undo it. A bare ROLLBACK is the text Prisma itself sends, so
     * the callback's is spelled with a comment.
     */
    const CONTROL_FORMS: ReadonlyArray<{
      form: string;
      committed: [number, number];
      fails?: true;
    }> = [
      { form: 'COMMIT', committed: [1, 1] },
      { form: 'END', committed: [1, 1] },
      { form: 'ROLLBACK -- by fn', committed: [0, 1] },
      { form: 'ABORT', committed: [0, 1] },
      { form: 'COMMIT AND CHAIN', committed: [1, 0] },
      { form: 'ROLLBACK AND CHAIN', committed: [0, 0] },
      { form: 'SAVEPOINT fn_point', committed: [0, 0] },
      { form: 'START TRANSACTION', committed: [0, 0] },
      { form: 'BEGIN', committed: [0, 0] },
      // 55000 with prepared transactions off. PostgreSQL rolls back and
      // reports no open transaction, but no command tag.
      {
        form: "PREPARE TRANSACTION 'fn_prepared'",
        committed: [0, 1],
        fails: true,
      },
      // The COMMIT tag arrives before the error that loses the result.
      { form: 'COMMIT; SELECT 1/0', committed: [1, 1], fails: true },
    ];

    it.each(['returns', 'throws a retryable error'] as const)(
      'with the text guard off, a callback that sends transaction control and %s is rejected once, and its connection is closed',
      async (ending) => {
        setPostgresTransactionTextGuardForTests(false);
        for (const [
          index,
          { form, committed, fails },
        ] of CONTROL_FORMS.entries()) {
          const pool = plainPool(1);
          const port = new PostgresTransactionAdapter(pool);
          const key = `ctl-${ending.length}-${index}`;
          let runs = 0;
          const outcome = await port
            .run(async (tx) => {
              runs += 1;
              await insert(tx, `${key}-before`);
              const sent = postgresClientOf(tx).$executeRawUnsafe(form);
              await (fails ? sent.catch(() => undefined) : sent);
              await insert(tx, `${key}-after`);
              if (ending !== 'returns') throw bareCommit('40001');
              return 'slipped';
            })
            .then(
              (value) => value,
              (error: unknown) =>
                error instanceof Error ? error.message : String(error),
            );
          expect({
            form,
            outcome,
            runs,
            committed: [
              await count(`${key}-before`),
              await count(`${key}-after`),
            ],
            pooled: pool.totalCount,
          }).toEqual({
            form,
            outcome: expect.stringMatching(ENDED),
            runs: 1,
            committed,
            pooled: 0,
          });
        }
      },
    );

    it('does not run fn again when a hidden COMMIT AND CHAIN is followed by a real serialization failure (R1)', async () => {
      setPostgresTransactionTextGuardForTests(false);
      await reads.query(
        `INSERT INTO ${table()} (key, value) VALUES ('r1-hot', 0)`,
      );
      const port = new PostgresTransactionAdapter(plainPool(1));
      let runs = 0;
      const outcome = await port
        .run(async (tx) => {
          runs += 1;
          await q(
            tx,
            `INSERT INTO "${schema}".${LEDGER} (account, amount) VALUES ('r1', 100)`,
          );
          await postgresClientOf(tx).$executeRawUnsafe('COMMIT AND CHAIN');
          await q(tx, `SELECT value FROM ${table()} WHERE key = 'r1-hot'`);
          if (runs === 1) {
            await reads.query(
              `UPDATE ${table()} SET value = value + 1 WHERE key = 'r1-hot'`,
            );
          }
          await q(
            tx,
            `UPDATE ${table()} SET value = value + 10 WHERE key = 'r1-hot'`,
          );
          return 'credited';
        })
        .then(
          (value) => value,
          (error: unknown) => error,
        );
      expect({
        runs,
        ledgerRows: await countLedger('r1'),
        hotValue: await valueOf('r1-hot'),
        message: outcome instanceof Error ? outcome.message : outcome,
        causeState: sqlStateOf((outcome as { cause?: unknown }).cause),
      }).toEqual({
        runs: 1,
        ledgerRows: 1,
        hotValue: 1,
        message: expect.stringMatching(ENDED),
        causeState: '40001',
      });
    });

    it('closes the connection after fn ended the transaction, so a session value fn committed is never handed out again', async () => {
      setPostgresTransactionTextGuardForTests(false);
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      const first = await sessionOf(pool);
      await expect(
        port.run(async (tx) => {
          const client = postgresClientOf(tx);
          await client.$queryRawUnsafe(
            `SELECT set_config('lock_timeout', '1401ms', false)`,
          );
          await client.$executeRawUnsafe('COMMIT AND CHAIN');
          return 'chained';
        }),
      ).rejects.toThrow(ENDED);
      const afterChain = await sessionOf(pool);
      await expect(
        port.run(async (tx) => {
          const client = postgresClientOf(tx);
          await client.$executeRawUnsafe('COMMIT');
          await client.$queryRawUnsafe(
            `SELECT set_config('lock_timeout', '1402ms', false)`,
          );
          throw new Error('planned');
        }),
      ).rejects.toThrow(ENDED);
      const afterThrow = await sessionOf(pool);
      expect([
        afterChain.pid === first.pid,
        afterThrow.pid === afterChain.pid,
      ]).toEqual([false, false]);
      expect(afterChain).toMatchObject(CLEAN);
      expect(afterThrow).toMatchObject(CLEAN);
    });

    it('sends RESET ALL once, after fn and before COMMIT, and nothing extra on a rollback', async () => {
      const pool = plainPool(1);
      const sent: string[] = [];
      pool.on('connect', (client) => {
        const query = client.query.bind(client);
        client.query = ((...args: unknown[]) => {
          sent.push(statementOf(args[0]));
          return (query as (...a: unknown[]) => unknown)(...args);
        }) as typeof client.query;
      });
      const port = new PostgresTransactionAdapter(pool);
      const setup = [
        'BEGIN',
        'SET LOCAL TRANSACTION ISOLATION LEVEL REPEATABLE READ',
        "SELECT SET_CONFIG('LOCK_TIMEOUT', $1, TRUE)",
      ];
      await port.run(async () => 'empty');
      expect(sent).toEqual([...setup, 'RESET ALL', 'COMMIT']);
      sent.length = 0;
      await expect(
        port.run(async () => {
          throw new Error('planned');
        }),
      ).rejects.toThrow('planned');
      expect(sent).toEqual([...setup, 'ROLLBACK']);
    });

    it('rejects with 25P02 and commits nothing when fn swallows a failed statement and returns (W2)', async () => {
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      let runs = 0;
      const outcome = await port
        .run(async (tx) => {
          runs += 1;
          await insert(tx, 'w2-before');
          await q(tx, 'SELECT 1/0').catch(() => undefined);
          return 'swallowed';
        })
        .then(
          (value) => value,
          (error: unknown) => error,
        );
      expect(sqlStateOf(outcome)).toBe('25P02');
      expect(runs).toBe(1);
      expect(await count('w2-before')).toBe(0);
      expect(pool.totalCount).toBe(1);
    });

    it.each([
      ['a COMMIT after a nested comment (E1)', '/* /* */ */ COMMIT'],
      ['a COMMIT after a vertical tab (E2)', 'SELECT 1;\vCOMMIT'],
      [
        'a COMMIT after a -- comment that a carriage return ends (E3)',
        'SELECT 1; -- x\rCOMMIT',
      ],
      [
        "a COMMIT after an N'' string ending in a backslash (E4)",
        "SELECT N'\\'; COMMIT; SELECT ''''",
      ],
      ['a ROLLBACK after a nested comment (E6)', '/* /* */ */ ROLLBACK'],
      ['a COMMIT after a leading -- comment', '-- x\nCOMMIT'],
      ['SAVEPOINT', 'SAVEPOINT fn_point'],
      ['RELEASE', 'RELEASE SAVEPOINT fn_point'],
      ['BEGIN', 'BEGIN'],
      ['START TRANSACTION', 'START TRANSACTION'],
      ['END', 'END'],
      ['ABORT', 'ABORT'],
      ['PREPARE TRANSACTION', "PREPARE TRANSACTION 'fn_prepared'"],
      [
        'set_config with a nested call before false',
        "SELECT set_config('lock_timeout', concat('1', 'ms'), false)",
      ],
      [
        'a session SET of a name that starts with local.',
        "SET local.foo = 'bar'",
      ],
      // #6725's review, FP11: PostgreSQL 19 reads both as session settings,
      // as 18.7 did (#6864).
      [
        'a session SET of local . foo, with spaces before the dot',
        "SET local . foo = 'a'",
      ],
      [
        'a session SET of local/**/.foo, with a comment before the dot',
        "SET local/**/.foo = 'b'",
      ],
      [
        'set_config whose false follows a -- comment that a carriage return ends',
        "SELECT set_config('lock_timeout', '1316ms', -- x\rfalse)",
      ],
      // #6725's review, finding 3: with it off, a plain string can hide a
      // statement from the guard. PostgreSQL 19 refuses `off` itself
      // (#6864); the guard still refuses every change of the setting.
      [
        'SET LOCAL standard_conforming_strings',
        'SET LOCAL standard_conforming_strings = off',
      ],
      [
        'SET LOCAL of a quoted standard_conforming_strings, after a comment',
        'SET /* x */ LOCAL "STANDARD_CONFORMING_STRINGS" TO on',
      ],
      [
        'set_config of standard_conforming_strings, even a local one',
        "SELECT set_config('standard_conforming_strings', 'off', true)",
      ],
      [
        'pg_catalog.set_config of a cast standard_conforming_strings',
        "SELECT pg_catalog.set_config('Standard_Conforming_Strings'::text, 'off', true)",
      ],
    ])('refuses %s and commits nothing', async (name, statement) => {
      const port = new PostgresTransactionAdapter(plainPool(1));
      const key = `refused ${name}`;
      await expect(
        port.run(async (tx) => {
          await insert(tx, `${key}-before`);
          await postgresClientOf(tx).$executeRawUnsafe(statement);
          await insert(tx, `${key}-after`);
          throw new Error('planned');
        }),
      ).rejects.toThrow(GUARD);
      expect(await count(`${key}-before`)).toBe(0);
      expect(await count(`${key}-after`)).toBe(0);
    });

    it('refuses a COMMIT that a raw() value puts in a tagged template (E5), and commits nothing', async () => {
      const port = new PostgresTransactionAdapter(plainPool(1));
      await expect(
        port.run(async (tx) => {
          await insert(tx, 'raw-commit-before');
          await postgresClientOf(tx).$executeRaw`${pgRaw('COMMIT')}`;
          await insert(tx, 'raw-commit-after');
          throw new Error('planned');
        }),
      ).rejects.toThrow(GUARD);
      expect(await count('raw-commit-before')).toBe(0);
      expect(await count('raw-commit-after')).toBe(0);
    });

    it('allows quoted and commented commit words, DO blocks and SET LOCAL, and keeps SET LOCAL values while fn runs', async () => {
      const pool = plainPool(1);
      const port = new PostgresTransactionAdapter(pool);
      const shown = await port.run(async (tx) => {
        const c = postgresClientOf(tx);
        await c.$queryRawUnsafe(
          'SELECT $$; COMMIT$$ AS a, $q$ ; ROLLBACK; $q$ AS b',
        );
        await c.$queryRawUnsafe(
          "SELECT E'it\\'s; COMMIT' AS a, 'it''s; COMMIT' AS b",
        );
        await c.$queryRawUnsafe("SELECT U&'d\\0061t; COMMIT' AS a");
        await c.$queryRawUnsafe("SELECT N'a\\' || '; COMMIT' AS a");
        await c.$queryRawUnsafe('SELECT /* a /* nested */ ; COMMIT */ 1 AS a');
        await c.$queryRaw`SELECT ${'commit'}::text AS a`;
        await c.$queryRaw`SELECT ${pgRaw("'x; COMMIT'")}::text AS a`;
        await c.$executeRawUnsafe('SELECT 1 AS begin; SELECT 2 AS "end"');
        await c.$executeRawUnsafe('DO $$ BEGIN PERFORM 1; END $$');
        await c.$queryRawUnsafe(
          "SELECT set_config('app.list', concat('a,', 'b'), true)",
        );
        await c.$executeRawUnsafe("SET LOCAL local.foo = 'x'");
        await c.$executeRawUnsafe("SET LOCAL lock_timeout = '4s'");
        await c.$queryRawUnsafe(
          "SELECT set_config('statement_timeout', '5s', true)",
        );
        // The comment ends at the carriage return, so the third argument is
        // `false OR true`, a local setting (#6725's review, FP12).
        await c.$queryRawUnsafe(
          "SELECT set_config('app.cr', 'on', false -- not the session form\r OR true)",
        );
        // A custom setting whose name holds the text is another setting.
        await c.$queryRawUnsafe(
          "SELECT set_config('app.standard_conforming_strings_seen', 'yes', true)",
        );
        return c.$queryRawUnsafe<Array<Record<string, string>>>(
          `SELECT current_setting('lock_timeout') AS lock_timeout,
                  current_setting('statement_timeout') AS statement_timeout,
                  current_setting('local.foo') AS local_foo,
                  current_setting('app.cr') AS app_cr`,
        );
      });
      expect(shown).toEqual([
        {
          lock_timeout: '4s',
          statement_timeout: '5s',
          local_foo: 'x',
          app_cr: 'on',
        },
      ]);
      expect(await sessionOf(pool)).toMatchObject(CLEAN);
      expect(pool.totalCount).toBe(1);
    });

    /**
     * #6725's review, fix round 1: a statement fn leaves running when it
     * returns, one it schedules for later, a setting that changes how strings
     * are read, and a connection fn checks out itself.
     */
    describe('what fn leaves running, schedules, or sends beside the transaction', () => {
      const ABORTED = /25P02|current transaction is aborted/i;
      const ENDED = /the Postgres transaction has ended/;
      const ENDED_BY_COMMIT =
        /ended inside the transaction function \(the server reported COMMIT\)/;
      const messageOf = (error: unknown) =>
        error instanceof Error ? error.message : String(error);
      const stateOf = (left: Promise<unknown>) =>
        left.then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error) ?? messageOf(error),
        );

      /** A plain pool of one that records each statement it sends. */
      const tracedPool = () => {
        const pool = plainPool(1);
        const sent: string[] = [];
        pool.on('connect', (client) => {
          const query = client.query.bind(client);
          client.query = ((...args: unknown[]) => {
            const statement = statementOf(args[0]);
            sent.push(statement.startsWith('INSERT') ? 'INSERT' : statement);
            return (query as (...a: unknown[]) => unknown)(...args);
          }) as typeof client.query;
        });
        return { pool, sent };
      };

      it('rejects, and commits nothing, when a statement fn left running fails (R3)', async () => {
        const into = () => `INSERT INTO ${table()} (key, value) VALUES`;
        const SHAPES: ReadonlyArray<{
          shape: string;
          leave: (c: PostgresTransactionClient, key: string) => Promise<string>;
          outcome: RegExp | string;
          left: RegExp | string;
          afterFn: string[];
          committed: [number, number];
        }> = [
          {
            // In direct pg, the unawaited INSERT runs before RESET ALL; its
            // 23505 aborts the transaction so RESET ALL fails with 25P02 and
            // COMMIT is never sent.
            shape: 'a failing literal INSERT',
            leave: (c, key) =>
              stateOf(c.$executeRawUnsafe(`${into()} ('${key}-before', 0)`)),
            outcome: ABORTED,
            left: '23505',
            afterFn: ['RESET ALL', 'ROLLBACK'],
            committed: [0, 0],
          },
          {
            shape: 'a failing parameterized INSERT',
            leave: (c, key) =>
              stateOf(
                c.$executeRawUnsafe(`${into()} ($1, 0)`, `${key}-before`),
              ),
            outcome: ABORTED,
            left: '23505',
            afterFn: ['RESET ALL', 'ROLLBACK'],
            committed: [0, 0],
          },
          {
            // A call scheduled to start after fn returns is immediately refused
            // by the closed client guard before hitting the wire.
            shape: 'a failing INSERT scheduled to start after fn returns',
            leave: (c, key) =>
              new Promise<string>((resolve) => {
                setImmediate(() => {
                  try {
                    resolve(
                      stateOf(
                        c.$executeRawUnsafe(
                          `${into()} ($1, 0)`,
                          `${key}-before`,
                        ),
                      ),
                    );
                  } catch (error) {
                    resolve(messageOf(error));
                  }
                });
              }),
            outcome: 'applied',
            left: ENDED.source,
            afterFn: ['RESET ALL', 'COMMIT'],
            committed: [1, 0],
          },
          {
            shape: 'a succeeding INSERT',
            leave: (c, key) =>
              stateOf(c.$executeRawUnsafe(`${into()} ($1, 0)`, `${key}-other`)),
            outcome: 'applied',
            left: 'ok',
            afterFn: ['RESET ALL', 'COMMIT'],
            committed: [1, 1],
          },
        ];
        for (const [index, expected] of SHAPES.entries()) {
          const { pool, sent } = tracedPool();
          const port = new PostgresTransactionAdapter(pool);
          const key = `r3-${index}`;
          let runs = 0;
          let left: Promise<string> = Promise.resolve('not left');
          const outcome = await port
            .run(async (tx) => {
              runs += 1;
              await insert(tx, `${key}-before`);
              left = expected.leave(postgresClientOf(tx), key);
              sent.push('<fn returns>');
              return 'applied';
            })
            .then((value) => value, messageOf);
          const leftValue = await left;
          expect({
            shape: expected.shape,
            outcome,
            runs,
            left: leftValue,
            afterFn: sent.slice(sent.indexOf('<fn returns>') + 1),
            committed: [
              await count(`${key}-before`),
              await count(`${key}-other`),
            ],
          }).toEqual({
            shape: expected.shape,
            outcome:
              typeof expected.outcome === 'string'
                ? expected.outcome
                : expect.stringMatching(expected.outcome),
            runs: 1,
            left:
              expected.left === ENDED.source
                ? expect.stringMatching(ENDED)
                : expected.left,
            afterFn: expected.afterFn,
            committed: expected.committed,
          });
        }
      });

      it('reports a COMMIT fn leaves running when it returns, and closes the connection (O1)', async () => {
        setPostgresTransactionTextGuardForTests(false);
        const pool = plainPool(1);
        const port = new PostgresTransactionAdapter(pool);
        let runs = 0;
        const outcome = await port
          .run(async (tx) => {
            runs += 1;
            await insert(tx, 'o1-before');
            void postgresClientOf(tx)
              .$executeRawUnsafe('COMMIT')
              .catch(() => undefined);
            return 'left running';
          })
          .then((value) => value, messageOf);
        expect({
          outcome,
          runs,
          committed: await count('o1-before'),
          pooled: pool.totalCount,
        }).toEqual({
          outcome: expect.stringMatching(ENDED_BY_COMMIT),
          runs: 1,
          committed: 1,
          pooled: 0,
        });
      });

      it('refuses a call fn schedules to run after it returns, so the setting it sends does not outlive the run', async () => {
        const pool = plainPool(1);
        const port = new PostgresTransactionAdapter(pool);
        let pidInside = 0;
        let late = 'not called';
        const outcome = await port.run(async (tx) => {
          const client = postgresClientOf(tx);
          const rows = await q(tx, 'SELECT pg_backend_pid() AS pid');
          pidInside = Number(rows[0].pid);
          await insert(tx, 'scheduled-before');
          setImmediate(() => {
            try {
              void client
                .$queryRawUnsafe(
                  `SELECT "set_config"('lock_timeout', '1599ms', false)`,
                )
                .catch(() => undefined);
              late = 'sent';
            } catch (error) {
              late = messageOf(error);
            }
          });
          return 'applied';
        });
        const { pid, ...session } = await sessionOf(pool);
        expect({
          outcome,
          late,
          committed: await count('scheduled-before'),
          sameBackend: pid === pidInside,
          ...session,
        }).toEqual({
          outcome: 'applied',
          late: 'the Postgres transaction has ended',
          committed: 1,
          sameBackend: true,
          ...CLEAN,
        });
      });

      it("refuses SET LOCAL standard_conforming_strings, so a plain string cannot hide a COMMIT from the guard (the review's B2c)", async () => {
        const port = new PostgresTransactionAdapter(plainPool(1));
        let runs = 0;
        const outcome = await port
          .run(async (tx) => {
            runs += 1;
            const c = postgresClientOf(tx);
            await insert(tx, 'scs-before');
            await c.$executeRawUnsafe(
              'SET LOCAL standard_conforming_strings = off',
            );
            // Where the setting can be off (before PostgreSQL 19), the first
            // string runs to the second quote and the COMMIT is a statement.
            // On 19 the server refuses `off` (the next test), so here the
            // guard alone answers: it refuses before the server sees the SET.
            await c.$executeRawUnsafe(
              "SELECT 'x\\' AS a, '; COMMIT; SELECT ''",
            );
            await insert(tx, 'scs-after');
            throw new Error('planned');
          })
          .then((value) => value, messageOf);
        expect({
          outcome,
          runs,
          committed: [await count('scs-before'), await count('scs-after')],
        }).toEqual({
          outcome: expect.stringMatching(GUARD),
          runs: 1,
          committed: [0, 0],
        });
      });

      // #6864: PostgreSQL 19 keeps standard_conforming_strings on. Sent past
      // the adapter, these three forms that turn it off are refused by the
      // server too (0A000), so for them the guard is defence in depth. A
      // hosted server may be another major, so this runs on the throwaway
      // server only, whose version the helper checks.
      (externalPostgresConfigured() ? it.skip : it)(
        'the throwaway PostgreSQL 19 refuses standard_conforming_strings = off itself (#6864)',
        async () => {
          const client = await plainPool(1).connect();
          try {
            const answers: string[] = [];
            for (const statement of [
              'SET LOCAL standard_conforming_strings = off',
              "SELECT set_config('standard_conforming_strings', 'off', true)",
              'SET standard_conforming_strings = off',
            ]) {
              await client.query('BEGIN');
              answers.push(await stateOf(client.query(statement)));
              await client.query('ROLLBACK');
            }
            const shown = await client.query(
              'SHOW standard_conforming_strings',
            );
            expect({
              answers,
              setting: shown.rows[0].standard_conforming_strings,
            }).toEqual({
              answers: ['0A000', '0A000', '0A000'],
              setting: 'on',
            });
          } finally {
            client.release();
          }
        },
      );

      it("lets fn read through a checkout of its own from the same pool, and commits both of fn's writes (F1)", async () => {
        const pool = plainPool(2);
        const port = new PostgresTransactionAdapter(pool);
        const outcome = await port
          .run(async (tx) => {
            await insert(tx, 'f1-before');
            const own = await pool.connect();
            try {
              await own.query('SELECT 1');
            } finally {
              own.release();
            }
            await insert(tx, 'f1-after');
            return 'applied';
          })
          .then((value) => value, messageOf);
        expect({
          outcome,
          committed: [await count('f1-before'), await count('f1-after')],
          pooled: pool.totalCount,
          checkedOut: checkedOut(pool),
        }).toEqual({
          outcome: 'applied',
          committed: [1, 1],
          pooled: 2,
          checkedOut: 0,
        });
      });

      it.each([
        'rethrows the unique violation',
        'throws postgresDuplicateIn',
      ] as const)(
        'reports a hidden COMMIT before a unique violation as the transaction ending, not as a duplicate, when fn %s (O4)',
        async (how) => {
          setPostgresTransactionTextGuardForTests(false);
          const pool = plainPool(1);
          const port = new PostgresTransactionAdapter(pool);
          const key = `o4-${how.length}`;
          let runs = 0;
          const outcome = await port
            .run(async (tx) => {
              runs += 1;
              await insert(tx, key);
              await postgresClientOf(tx).$executeRawUnsafe('COMMIT AND CHAIN');
              try {
                await insert(tx, key);
              } catch (error) {
                if (
                  how === 'throws postgresDuplicateIn' &&
                  isPostgresUniqueViolation(error)
                ) {
                  throw postgresDuplicateIn(tx, error);
                }
                throw error;
              }
              return 'not reached';
            })
            .then(
              (value) => value,
              (error: unknown) => error,
            );
          const cause = (outcome as { cause?: unknown }).cause;
          expect({
            runs,
            duplicate: outcome instanceof DuplicateKeyError,
            message: messageOf(outcome),
            cause:
              cause instanceof DuplicateKeyError
                ? 'DuplicateKeyError'
                : sqlStateOf(cause),
            committed: await count(key),
            pooled: pool.totalCount,
          }).toEqual({
            runs: 1,
            duplicate: false,
            message: expect.stringMatching(ENDED_BY_COMMIT),
            cause:
              how === 'throws postgresDuplicateIn'
                ? 'DuplicateKeyError'
                : '23505',
            committed: 1,
            pooled: 0,
          });
        },
      );

      it("resets a setting fn changed to the pool's startup value, not to the server default", async () => {
        const pool = plainPool(1, {
          options: '-c statement_timeout=9s -c lock_timeout=7s',
        });
        const port = new PostgresTransactionAdapter(pool);
        const inside = await port.run(async (tx) => {
          const c = postgresClientOf(tx);
          await c.$queryRawUnsafe(
            `SELECT "set_config"('statement_timeout', '1601ms', false)`,
          );
          await c.$queryRawUnsafe(
            `SELECT "set_config"('lock_timeout', '1602ms', false)`,
          );
          await insert(tx, 'startup-option');
          return c.$queryRawUnsafe<Array<Record<string, string>>>(
            `SELECT current_setting('statement_timeout') AS statement_timeout,
                    current_setting('lock_timeout') AS lock_timeout`,
          );
        });
        const client = await pool.connect();
        try {
          const { rows } = await client.query(
            `SELECT name, setting, source FROM pg_settings
              WHERE name IN ('lock_timeout', 'statement_timeout')
              ORDER BY name`,
          );
          expect({
            inside,
            committed: await count('startup-option'),
            after: rows,
          }).toEqual({
            inside: [{ statement_timeout: '1601ms', lock_timeout: '1602ms' }],
            committed: 1,
            after: [
              { name: 'lock_timeout', setting: '7000', source: 'client' },
              { name: 'statement_timeout', setting: '9000', source: 'client' },
            ],
          });
        } finally {
          client.release();
        }
      });
    });
  });
});
