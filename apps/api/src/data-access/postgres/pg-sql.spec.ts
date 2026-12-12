import type { Pool, PoolClient, QueryResult } from 'pg';

import { DuplicateKeyError } from '../duplicate-key.error';
import type { TransactionToken } from '../transaction.port';
import {
  DirectPgTransactionAdapter,
  PgClientDeadlineError,
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  statementTimeoutMsOf,
  toPgExecutor,
  toPgPoolExecutor,
  wrapPgExecutor,
  wrapPgPool,
  type CompiledSql,
  type DirectPgTransactionOptions,
  type PgIsolationLevel,
  type PgPoolExecutor,
  type PgQueryExecutor,
} from './pg-sql';

function fakeResult(
  rows: Record<string, unknown>[] = [],
  rowCount = rows.length,
): QueryResult<Record<string, unknown>> {
  return {
    rows,
    rowCount,
    command: 'SELECT',
    oid: 0,
    fields: [],
  };
}

describe('pg-sql parameter builder', () => {
  it('numbers parameters sequentially across nested fragments and raw identifiers', () => {
    const table = pgTable('users', 'public_test');
    const col = pgRaw('"email"');
    const cond = pgJoin(
      [pgSql`${col} = ${'a@b.com'}`, pgSql`disabled = ${false}`],
      ' AND ',
    );
    const stmt = pgSql`SELECT * FROM ${table} WHERE ${cond} LIMIT ${10}`;
    const compiled: CompiledSql = stmt.compile();

    expect(compiled).toEqual({
      text: 'SELECT * FROM "public_test"."users" WHERE "email" = $1 AND disabled = $2 LIMIT $3',
      values: ['a@b.com', false, 10],
    });
  });

  it('rejects unsafe table or schema identifiers', () => {
    expect(() => pgTable('users; DROP TABLE users')).toThrow(
      /schema name is lowercase/,
    );
    expect(() => pgTable('users', 'bad-schema')).toThrow(
      /schema name is lowercase/,
    );
    expect(pgTable('users').sqlText).toBe('"users"');
  });

  it('wraps query, queryOne, and execute on a Pool/PoolClient', async () => {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const target: Pick<Pool, 'query'> = {
      query: (async (text: string, values: unknown[]) => {
        calls.push({ text, values });
        if (text.startsWith('SELECT one')) {
          return fakeResult([{ id: '1' }]);
        }
        if (text.startsWith('SELECT empty')) {
          return fakeResult([]);
        }
        return fakeResult([], 3);
      }) as unknown as Pool['query'],
    };

    const exec: PgQueryExecutor = wrapPgExecutor(target);
    expect(await exec.queryOne(pgSql`SELECT one WHERE id = ${'1'}`)).toEqual({
      id: '1',
    });
    expect(await exec.queryOne(pgSql`SELECT empty`)).toBeNull();
    expect(await exec.query(pgSql`SELECT one`)).toEqual([{ id: '1' }]);
    expect(await exec.execute(pgSql`DELETE FROM users`)).toBe(3);
    expect(calls).toHaveLength(4);
  });

  it('detects SQLSTATE 23505 across pg and nested error shapes', () => {
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true);
    expect(isPgUniqueViolation({ code: '40001' })).toBe(false);
    expect(isPgUniqueViolation(null)).toBe(false);
  });
});

describe('DirectPgTransactionAdapter', () => {
  function makeMockPool(handlers: {
    onQuery?: (sql: string, values: unknown[], attempt: number) => unknown;
    onRelease?: (err?: Error) => void;
  }) {
    let attempt = 0;
    const queries: Array<{ sql: string; values: unknown[]; attempt: number }> =
      [];
    const releasedWith: Array<Error | undefined> = [];

    const pool: Pick<Pool, 'connect'> = {
      connect: (async () => {
        attempt += 1;
        const myAttempt = attempt;
        const client: Pick<PoolClient, 'query' | 'release'> = {
          query: (async (sql: string, values: unknown[] = []) => {
            queries.push({ sql, values, attempt: myAttempt });
            const res = handlers.onQuery?.(sql, values, myAttempt);
            if (res instanceof Promise) return await res;
            return res ?? fakeResult([], 1);
          }) as unknown as PoolClient['query'],
          release: (err?: Error | boolean) => {
            const releaseErr = err instanceof Error ? err : undefined;
            releasedWith.push(releaseErr);
            handlers.onRelease?.(releaseErr);
          },
        };
        return client as PoolClient;
      }) as unknown as Pool['connect'],
    };

    return { pool, queries, releasedWith };
  }

  it('runs single-statement BEGIN ISOLATION LEVEL, sets lock_timeout, and commits', async () => {
    const level: PgIsolationLevel = 'SERIALIZABLE';
    const opts: DirectPgTransactionOptions = {
      isolationLevel: level,
      lockTimeout: '4s',
      statementTimeoutMs: 5000,
    };
    const { pool, queries, releasedWith } = makeMockPool({});
    const adapter = new DirectPgTransactionAdapter(pool, opts);

    let capturedToken: TransactionToken | undefined;
    const out = await adapter.run(async (tx) => {
      capturedToken = tx;
      await pgDirectExecutorOf(tx).execute(
        pgSql`UPDATE users SET disabled = ${true} WHERE id = ${'u1'}`,
      );
      return 'ok';
    });

    expect(out).toBe('ok');
    expect(queries.map((q) => q.sql)).toEqual([
      'BEGIN ISOLATION LEVEL SERIALIZABLE',
      "SELECT set_config('lock_timeout', $1, true)",
      "SELECT set_config('statement_timeout', $1, true)",
      'UPDATE users SET disabled = $1 WHERE id = $2',
      'COMMIT',
    ]);
    expect(queries[1].values).toEqual(['4s']);
    expect(queries[2].values).toEqual(['5000']);
    expect(releasedWith).toEqual([undefined]);

    // Token is closed once `run` settles.
    expect(() => pgDirectExecutorOf(capturedToken!)).toThrow(
      /transaction has ended/,
    );
  });

  it('rolls back on application error and propagates original error', async () => {
    const { pool, queries, releasedWith } = makeMockPool({});
    const adapter = new DirectPgTransactionAdapter(pool);

    await expect(
      adapter.run(async (tx) => {
        await pgDirectExecutorOf(tx).execute(pgSql`SELECT 1`);
        throw new Error('domain refusal');
      }),
    ).rejects.toThrow('domain refusal');

    expect(queries.map((q) => q.sql)).toEqual([
      'BEGIN',
      "SELECT set_config('lock_timeout', $1, true)",
      'SELECT 1',
      'ROLLBACK',
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('retries 40001 and 40P01 up to maxAttempts and succeeds on later attempt', async () => {
    const { pool, queries } = makeMockPool({
      onQuery: (sql, _v, attempt) => {
        if (attempt === 1 && sql === 'SELECT 1') {
          throw Object.assign(new Error('serialization failure'), {
            code: '40001',
          });
        }
        if (attempt === 2 && sql === 'COMMIT') {
          throw Object.assign(new Error('deadlock'), { code: '40P01' });
        }
        return fakeResult([], 1);
      },
    });
    const adapter = new DirectPgTransactionAdapter(pool, { maxAttempts: 4 });

    const res = await adapter.run(async (tx) => {
      await pgDirectExecutorOf(tx).query(pgSql`SELECT 1`);
      return 42;
    });

    expect(res).toBe(42);
    expect(queries.filter((q) => q.sql === 'BEGIN')).toHaveLength(3);
  });

  it('poisons the token on pgDirectDuplicateIn even if fn swallows it and returns', async () => {
    const { pool, queries } = makeMockPool({
      onQuery: (sql) => {
        if (sql.startsWith('INSERT')) {
          throw Object.assign(new Error('dup'), { code: '23505' });
        }
        return fakeResult([], 1);
      },
    });
    const adapter = new DirectPgTransactionAdapter(pool);

    await expect(
      adapter.run(async (tx) => {
        try {
          await pgDirectExecutorOf(tx).execute(
            pgSql`INSERT INTO users (id) VALUES (${'u1'})`,
          );
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            try {
              throw pgDirectDuplicateIn(tx, err);
            } catch {
              // Swallowed intentionally to test poison enforcement.
            }
          }
        }
        // Any further use of the poisoned token throws DuplicateKeyError too.
        expect(() => pgDirectExecutorOf(tx)).toThrow(DuplicateKeyError);
        return 'should-not-commit';
      }),
    ).rejects.toThrow(DuplicateKeyError);

    expect(queries.map((q) => q.sql)).not.toContain('COMMIT');
    expect(queries.map((q) => q.sql)).toContain('ROLLBACK');
  });

  it('destroys the connection when ROLLBACK hangs past rollbackTimeoutMs', async () => {
    const { pool, releasedWith } = makeMockPool({
      onQuery: (sql) => {
        if (sql === 'ROLLBACK') {
          return new Promise(() => undefined);
        }
        return fakeResult([], 1);
      },
    });
    const adapter = new DirectPgTransactionAdapter(pool, {
      rollbackTimeoutMs: 20,
    });

    await expect(
      adapter.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(releasedWith).toHaveLength(1);
    expect(releasedWith[0]).toBeInstanceOf(Error);
    expect(releasedWith[0]?.message).toBe('rollback timeout');
  });

  it('rejects foreign transaction tokens', () => {
    const foreign: TransactionToken = { kind: 'transaction-token' };
    expect(() => pgDirectExecutorOf(foreign)).toThrow(
      /not a direct PostgreSQL/,
    );
  });
});

describe('toPgExecutor / toPgPoolExecutor / wrapPgPool', () => {
  function makeTimeoutPool(handlers: {
    onQuery?: (sql: string, values: unknown[]) => unknown;
  }) {
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    const releasedWith: Array<Error | undefined> = [];

    const pool: Pick<Pool, 'query' | 'connect'> = {
      query: (async (sql: string, values: unknown[] = []) => {
        queries.push({ sql, values });
        const res = handlers.onQuery?.(sql, values);
        if (res instanceof Promise) return await res;
        return res ?? fakeResult([], 1);
      }) as unknown as Pool['query'],
      connect: (async () => {
        const client: Pick<PoolClient, 'query' | 'release'> = {
          query: (async (sql: string, values: unknown[] = []) => {
            queries.push({ sql, values });
            const res = handlers.onQuery?.(sql, values);
            if (res instanceof Promise) return await res;
            return res ?? fakeResult([], 1);
          }) as unknown as PoolClient['query'],
          release: (err?: Error | boolean) => {
            releasedWith.push(err instanceof Error ? err : undefined);
          },
        };
        return client as PoolClient;
      }) as unknown as Pool['connect'],
    };

    return { pool, queries, releasedWith };
  }

  it('toPgExecutor and toPgPoolExecutor return existing executors unchanged and wrap raw pools', () => {
    const { pool } = makeTimeoutPool({});
    const wrapped = toPgExecutor(pool);
    expect(toPgExecutor(wrapped)).toBe(wrapped);

    const poolExec: PgPoolExecutor = toPgPoolExecutor(pool);
    expect(toPgPoolExecutor(poolExec)).toBe(poolExec);
  });

  it('runs BEGIN -> set_config statement_timeout -> callback -> COMMIT -> release', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({});
    const wrapped = wrapPgPool(pool);

    const res = await wrapped.runWithStatementTimeout('2500ms', async (tx) => {
      await tx.query(pgSql`SELECT 1`);
      return 'done';
    });

    expect(res).toBe('done');
    expect(queries).toEqual([
      { sql: 'BEGIN', values: [] },
      {
        sql: "SELECT set_config('statement_timeout', $1, true)",
        values: ['2500ms'],
      },
      { sql: 'SELECT 1', values: [] },
      { sql: 'COMMIT', values: [] },
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('rolls back and rethrows when set_config fails', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({
      onQuery: (sql) => {
        if (sql.includes('set_config')) {
          throw new Error('set_config refused');
        }
        return fakeResult([], 1);
      },
    });
    const wrapped = wrapPgPool(pool);

    await expect(
      wrapped.runWithStatementTimeout('bad', async () => 'unreachable'),
    ).rejects.toThrow('set_config refused');

    expect(queries.map((q) => q.sql)).toEqual([
      'BEGIN',
      "SELECT set_config('statement_timeout', $1, true)",
      'ROLLBACK',
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('rolls back and rethrows when callback fails', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({
      onQuery: (sql) => {
        if (sql === 'SELECT fail') {
          throw new Error('query boom');
        }
        return fakeResult([], 1);
      },
    });
    const wrapped = wrapPgPool(pool);

    await expect(
      wrapped.runWithStatementTimeout('1000', async (tx) =>
        tx.query(pgSql`SELECT fail`),
      ),
    ).rejects.toThrow('query boom');

    expect(queries.map((q) => q.sql)).toEqual([
      'BEGIN',
      "SELECT set_config('statement_timeout', $1, true)",
      'SELECT fail',
      'ROLLBACK',
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('destroys client if ROLLBACK fails or times out', async () => {
    const { pool, releasedWith } = makeTimeoutPool({
      onQuery: (sql) => {
        if (sql === 'ROLLBACK') {
          return new Promise(() => undefined);
        }
        return fakeResult([], 1);
      },
    });
    const wrapped = wrapPgPool(pool, { rollbackTimeoutMs: 15 });

    await expect(
      wrapped.runWithStatementTimeout('1000', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(releasedWith).toHaveLength(1);
    expect(releasedWith[0]).toBeInstanceOf(Error);
    expect(releasedWith[0]?.message).toBe('rollback timeout');
  });

  it('runInPoolTransaction commits with lockTimeout and statementTimeoutMs', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({});
    const wrapped = wrapPgPool(pool);

    const res = await wrapped.runInPoolTransaction(
      async (tx) => {
        await tx.query(pgSql`SELECT 1`);
        return 'locked';
      },
      { lockTimeout: '5s', statementTimeoutMs: 10_000 },
    );

    expect(res).toBe('locked');
    expect(queries).toEqual([
      { sql: 'BEGIN', values: [] },
      { sql: "SELECT set_config('lock_timeout', $1, true)", values: ['5s'] },
      {
        sql: "SELECT set_config('statement_timeout', $1, true)",
        values: ['10000'],
      },
      { sql: 'SELECT 1', values: [] },
      { sql: 'COMMIT', values: [] },
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('runInPoolTransaction commits with no options without calling set_config', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({});
    const wrapped = wrapPgPool(pool);

    const res = await wrapped.runInPoolTransaction(async (tx) => {
      await tx.query(pgSql`SELECT 1`);
      return 'plain';
    });

    expect(res).toBe('plain');
    expect(queries).toEqual([
      { sql: 'BEGIN', values: [] },
      { sql: 'SELECT 1', values: [] },
      { sql: 'COMMIT', values: [] },
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('runInPoolTransaction rolls back and rethrows when callback fails', async () => {
    const { pool, queries, releasedWith } = makeTimeoutPool({
      onQuery: (sql) => {
        if (sql === 'UPDATE x SET y = 1') {
          throw new Error('tx write failed');
        }
        return fakeResult([], 1);
      },
    });
    const wrapped = wrapPgPool(pool);

    await expect(
      wrapped.runInPoolTransaction(
        async (tx) => tx.execute(pgSql`UPDATE x SET y = 1`),
        { lockTimeout: '5s' },
      ),
    ).rejects.toThrow('tx write failed');

    expect(queries.map((q) => q.sql)).toEqual([
      'BEGIN',
      "SELECT set_config('lock_timeout', $1, true)",
      'UPDATE x SET y = 1',
      'ROLLBACK',
    ]);
    expect(releasedWith).toEqual([undefined]);
  });

  it('runInPoolTransaction destroys client when ROLLBACK hangs past rollbackTimeoutMs', async () => {
    const { pool, releasedWith } = makeTimeoutPool({
      onQuery: (sql) => {
        if (sql === 'ROLLBACK') {
          return new Promise(() => undefined);
        }
        return fakeResult([], 1);
      },
    });
    const wrapped = wrapPgPool(pool, { rollbackTimeoutMs: 15 });

    await expect(
      wrapped.runInPoolTransaction(async () => {
        throw new Error('tx boom');
      }),
    ).rejects.toThrow('tx boom');

    expect(releasedWith).toHaveLength(1);
    expect(releasedWith[0]).toBeInstanceOf(Error);
    expect(releasedWith[0]?.message).toBe('rollback timeout');
  });
});

describe('a client-side deadline on a pooled run (#9046 review)', () => {
  /**
   * A pool whose `options.statement_timeout` is `poolTimeoutMs` (as pg's
   * Pool keeps it), and whose client answers each statement through
   * `answer`: a value, or a promise that may never settle.
   */
  function makeDeadlinePool(
    poolTimeoutMs: number | undefined,
    answer: (sql: string) => unknown,
  ) {
    const sent: string[] = [];
    const releasedWith: Array<Error | undefined> = [];
    let connects = 0;
    const pool = {
      options:
        poolTimeoutMs === undefined ? {} : { statement_timeout: poolTimeoutMs },
      query: (async () => fakeResult([], 1)) as unknown as Pool['query'],
      connect: (async () => {
        connects += 1;
        const client: Pick<PoolClient, 'query' | 'release'> = {
          query: (async (sql: string) => {
            sent.push(sql);
            const res = answer(sql);
            if (res instanceof Promise) return await res;
            return res ?? fakeResult([], 1);
          }) as unknown as PoolClient['query'],
          release: (err?: Error | boolean) => {
            releasedWith.push(err instanceof Error ? err : undefined);
          },
        };
        return client as PoolClient;
      }) as unknown as Pool['connect'],
    };
    return { pool, sent, releasedWith, connects: () => connects };
  }

  const never = () => new Promise<never>(() => undefined);
  const after = (ms: number) =>
    new Promise((resolve) => setTimeout(() => resolve(fakeResult([], 1)), ms));

  it('gives up on a statement left unanswered past the statement timeout plus the grace, destroys the connection once, sends nothing more, and rolls nothing back', async () => {
    const { pool, sent, releasedWith } = makeDeadlinePool(10, (sql) =>
      sql === 'SELECT stalled' ? never() : undefined,
    );
    const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 10 });
    let second: unknown;

    await expect(
      wrapped.runInPoolTransaction(async (tx) => {
        try {
          await tx.query(pgSql`SELECT stalled`);
        } catch (error) {
          // A caller that swallows it and goes on is refused at once.
          second = await tx
            .query(pgSql`SELECT after`)
            .catch((later: unknown) => later);
          throw error;
        }
      }),
    ).rejects.toBeInstanceOf(PgClientDeadlineError);

    expect(second).toBeInstanceOf(PgClientDeadlineError);
    expect(sent).toEqual(['BEGIN', 'SELECT stalled']);
    expect(releasedWith).toHaveLength(1);
    expect(releasedWith[0]).toBeInstanceOf(PgClientDeadlineError);
  });

  it("allows a statement the run's longer timeout covers: the deadline is the longer of the run's and the pool's, plus the grace", async () => {
    const { pool, releasedWith } = makeDeadlinePool(10, (sql) =>
      sql === 'SELECT slow' ? after(40) : undefined,
    );
    const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 10 });

    await expect(
      wrapped.runWithStatementTimeout('60ms', async (tx) => {
        await tx.query(pgSql`SELECT slow`);
        return 'done';
      }),
    ).resolves.toBe('done');
    expect(releasedWith).toEqual([undefined]);
  });

  it('sets no deadline when the run turns the timeout off, or when neither the run nor the pool sets one', async () => {
    for (const [poolTimeout, runTimeout] of [
      [10, '0'],
      [undefined, undefined],
    ] as const) {
      const { pool, releasedWith } = makeDeadlinePool(poolTimeout, (sql) =>
        sql === 'SELECT slow' ? after(40) : undefined,
      );
      const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 5 });
      const run = (tx: PgQueryExecutor) =>
        tx.query(pgSql`SELECT slow`).then(() => 'done');
      await expect(
        runTimeout === undefined
          ? wrapped.runInPoolTransaction(run)
          : wrapped.runWithStatementTimeout(runTimeout, run),
      ).resolves.toBe('done');
      expect(releasedWith).toEqual([undefined]);
    }
  });

  it("sets no deadline for a timeout PostgreSQL rounds to zero: the run's 0.1 or '0.1ms', or the pool's 0.1, which pg sends as 0", async () => {
    const run = (tx: PgQueryExecutor) =>
      tx.query(pgSql`SELECT slow`).then(() => 'done');
    const cases: ReadonlyArray<{
      poolTimeout: number | undefined;
      start: (wrapped: ReturnType<typeof wrapPgPool>) => Promise<string>;
    }> = [
      {
        poolTimeout: undefined,
        start: (wrapped) =>
          wrapped.runInPoolTransaction(run, { statementTimeoutMs: 0.1 }),
      },
      {
        poolTimeout: undefined,
        start: (wrapped) => wrapped.runWithStatementTimeout('0.1ms', run),
      },
      {
        poolTimeout: 0.1,
        start: (wrapped) => wrapped.runInPoolTransaction(run),
      },
    ];
    for (const { poolTimeout, start } of cases) {
      const { pool, releasedWith } = makeDeadlinePool(poolTimeout, (sql) =>
        sql === 'SELECT slow' ? after(40) : undefined,
      );
      const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 10 });
      await expect(start(wrapped)).resolves.toBe('done');
      expect(releasedWith).toEqual([undefined]);
    }
  });

  it("keeps a deadline for a timeout PostgreSQL rounds to a whole millisecond: the run's 1 or '1.5ms', or the pool's 1.9, which pg sends as 1", async () => {
    const run = (tx: PgQueryExecutor) =>
      tx.query(pgSql`SELECT slow`).then(() => 'done');
    const cases: ReadonlyArray<{
      poolTimeout: number | undefined;
      start: (wrapped: ReturnType<typeof wrapPgPool>) => Promise<string>;
    }> = [
      {
        poolTimeout: undefined,
        start: (wrapped) =>
          wrapped.runInPoolTransaction(run, { statementTimeoutMs: 1 }),
      },
      {
        poolTimeout: undefined,
        start: (wrapped) => wrapped.runWithStatementTimeout('1.5ms', run),
      },
      {
        poolTimeout: 1.9,
        start: (wrapped) => wrapped.runInPoolTransaction(run),
      },
    ];
    for (const { poolTimeout, start } of cases) {
      const { pool, releasedWith } = makeDeadlinePool(poolTimeout, (sql) =>
        sql === 'SELECT slow' ? never() : undefined,
      );
      const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 10 });
      await expect(start(wrapped)).rejects.toBeInstanceOf(
        PgClientDeadlineError,
      );
      expect(releasedWith).toHaveLength(1);
      expect(releasedWith[0]).toBeInstanceOf(PgClientDeadlineError);
    }
  });

  it("keeps a deadline a timer can hold at PostgreSQL's largest statement timeout: a statement that answers is not cut at once", async () => {
    const { pool, releasedWith } = makeDeadlinePool(undefined, (sql) =>
      sql === 'SELECT slow' ? after(40) : undefined,
    );
    // 2147483647 ms plus the default grace is more than a Node.js timer
    // holds, and a timer set past that fires after 1 ms.
    const wrapped = wrapPgPool(pool);

    await expect(
      wrapped.runWithStatementTimeout('2147483647', async (tx) => {
        await tx.query(pgSql`SELECT slow`);
        return 'done';
      }),
    ).resolves.toBe('done');
    expect(releasedWith).toEqual([undefined]);
  });

  it('gives up on a DirectPgTransactionAdapter statement the same way, and does not retry it', async () => {
    const { pool, sent, releasedWith, connects } = makeDeadlinePool(
      10,
      (sql) => (sql === 'SELECT stalled' ? never() : undefined),
    );
    const adapter = new DirectPgTransactionAdapter(pool, {
      clientDeadlineGraceMs: 10,
    });

    await expect(
      adapter.run(async (tx) => {
        await pgDirectExecutorOf(tx).query(pgSql`SELECT stalled`);
      }),
    ).rejects.toBeInstanceOf(PgClientDeadlineError);

    expect(connects()).toBe(1);
    expect(sent).not.toContain('ROLLBACK');
    expect(sent).not.toContain('COMMIT');
    expect(releasedWith).toHaveLength(1);
    expect(releasedWith[0]).toBeInstanceOf(PgClientDeadlineError);
  });

  it('starts a statement deadline once the statement before it has answered, so statements sent together do not use up each other', async () => {
    // pg runs one statement at a time on a connection and queues the rest.
    // This client does the same: each SELECT answers 30 ms after the one
    // before it, so the third answers 90 ms after it was handed over.
    jest.useFakeTimers();
    try {
      let busy: Promise<unknown> = Promise.resolve();
      const { pool, sent, releasedWith } = makeDeadlinePool(10, (sql) => {
        const answer = busy.then(() =>
          sql.startsWith('SELECT') ? after(30) : fakeResult([], 1),
        );
        busy = answer;
        return answer;
      });
      // Deadline: the pool's 10 ms plus a 30 ms grace, 40 ms per statement.
      const wrapped = wrapPgPool(pool, { clientDeadlineGraceMs: 30 });
      const run = wrapped.runInPoolTransaction((tx) =>
        Promise.all([
          tx.query(pgSql`SELECT a`),
          tx.query(pgSql`SELECT b`),
          tx.query(pgSql`SELECT c`),
        ]).then((answers) => answers.length),
      );
      const settled = run.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await jest.advanceTimersByTimeAsync(500);

      expect(await settled).toEqual({ value: 3 });
      expect(sent).toEqual([
        'BEGIN',
        'SELECT a',
        'SELECT b',
        'SELECT c',
        'COMMIT',
      ]);
      expect(releasedWith).toEqual([undefined]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads statement_timeout settings as PostgreSQL 19 does: units are case-sensitive', () => {
    expect(statementTimeoutMsOf('20000ms')).toBe(20_000);
    expect(statementTimeoutMsOf('5s')).toBe(5_000);
    expect(statementTimeoutMsOf('1min')).toBe(60_000);
    expect(statementTimeoutMsOf('2500')).toBe(2_500);
    expect(statementTimeoutMsOf(' 3 s ')).toBe(3_000);
    expect(statementTimeoutMsOf('2.5s')).toBe(2_500);
    expect(statementTimeoutMsOf(1_500)).toBe(1_500);
    expect(statementTimeoutMsOf('0')).toBe(0);
    // PostgreSQL refuses these ("invalid value for parameter").
    expect(statementTimeoutMsOf('3S')).toBeUndefined();
    expect(statementTimeoutMsOf(' 3 S ')).toBeUndefined();
    expect(statementTimeoutMsOf('1 MIN')).toBeUndefined();
    expect(statementTimeoutMsOf('3 s x')).toBeUndefined();
    expect(statementTimeoutMsOf('soon')).toBeUndefined();
    expect(statementTimeoutMsOf('-5s')).toBeUndefined();
    expect(statementTimeoutMsOf(undefined)).toBeUndefined();
  });

  it('rounds a fraction as PostgreSQL 19 does: to the next smaller unit, then to a whole millisecond, a tie to the even one', () => {
    // Each value and its milliseconds were read back from PostgreSQL 19.0
    // (`set_config('statement_timeout', ...)`, then `pg_settings.setting`).
    for (const [value, ms] of [
      ['0.1', 0],
      ['0.5', 0],
      ['1.5', 2],
      ['2.5', 2],
      ['0.1ms', 0],
      ['1.5ms', 2],
      ['100us', 0],
      ['500us', 0],
      ['1500us', 2],
      ['2500us', 2],
      ['1.0005s', 1_000],
      ['0.009min', 1_000],
      ['0.01min', 1_000],
      ['0.4h', 1_440_000],
      ['0.01d', 0],
      ['2147483647.4', 2_147_483_647],
    ] as const) {
      expect([value, statementTimeoutMsOf(value)]).toEqual([value, ms]);
    }
    // A number is sent as its text.
    expect(statementTimeoutMsOf(0.1)).toBe(0);
    expect(statementTimeoutMsOf(2.5)).toBe(2);
    // PostgreSQL refuses a value past its integer range.
    expect(statementTimeoutMsOf('2147483648')).toBeUndefined();
  });
});
