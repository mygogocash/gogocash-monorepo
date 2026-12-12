import type { Pool, PoolClient } from 'pg';

import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresDatabaseStatusReader } from './database-status.reader';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[database status reader postgres spec] skipped: ${skipReason}`);
}

/** Everything but `Date`, so a test can move the process clock and leave I/O alone. */
const DO_NOT_FAKE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

const OTHER_KEY = 'some-other-job:v1';

type Statement = { readonly text: string; readonly values: unknown[] };

/**
 * A pool that hands out the real pool's clients behind a proxy that logs every
 * statement, and leaves the real client untouched (a pooled client is reused).
 */
function recordingPool(real: Pool, log: Statement[]) {
  return {
    query: real.query.bind(real),
    connect: async (): Promise<PoolClient> => {
      const client = await real.connect();
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return (...args: unknown[]) => {
              const first = args[0];
              if (typeof first === 'string') {
                log.push({
                  text: first.replace(/\s+/g, ' ').trim(),
                  values: Array.isArray(args[1]) ? args[1] : [],
                });
              } else {
                const config = first as { text: string; values?: unknown[] };
                log.push({
                  text: config.text.replace(/\s+/g, ' ').trim(),
                  values: config.values ?? [],
                });
              }
              return (
                target.query as unknown as (...queryArgs: unknown[]) => unknown
              )(...args);
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === 'function'
            ? (value as (...fnArgs: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    },
  } as unknown as Pick<Pool, 'query' | 'connect'>;
}

describePostgres(
  'PostgresDatabaseStatusReader on PostgreSQL 19 (#6431, part B)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('dbstatus');
      pool = server.newPool(4);
      await applyMigrationFile(pool, '0005_core_users.sql', schema);
      await applyMigrationFile(
        pool,
        '0051_platform_ops_and_misc_tables.sql',
        schema,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".scheduler_locks`);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const reader = (options: { statementTimeoutMs?: number } = {}) =>
      new PostgresDatabaseStatusReader(pool, { schema, ...options });

    /** `expiresAtSql` is a SQL expression on the database's own clock. */
    async function putLock(
      id: string,
      ownerToken: string,
      expiresAtSql: string,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".scheduler_locks
           (id, owner_token, counter, expires_at)
         VALUES ($1, $2, 1, ${expiresAtSql})`,
        [id, ownerToken],
      );
    }

    describe('the scheduler lock row', () => {
      it('is null when the table holds no row for the key', async () => {
        const snapshot = await reader().read(SCHEDULER_LOCK_KEY);

        expect(snapshot.lock).toBeNull();
      });

      it('gives the owner of a live lease, not expired', async () => {
        await putLock(
          SCHEDULER_LOCK_KEY,
          'owner-live',
          "now() + interval '1 hour'",
        );

        const snapshot = await reader().read(SCHEDULER_LOCK_KEY);

        expect(snapshot.lock).toEqual({
          ownerToken: 'owner-live',
          expired: false,
        });
      });

      it('marks a lease that ended a minute ago as expired', async () => {
        await putLock(
          SCHEDULER_LOCK_KEY,
          'owner-gone',
          "now() - interval '1 minute'",
        );

        const snapshot = await reader().read(SCHEDULER_LOCK_KEY);

        expect(snapshot.lock).toEqual({
          ownerToken: 'owner-gone',
          expired: true,
        });
      });

      it('marks a released lock as expired: release() sets the end of the lease to the epoch', async () => {
        await putLock(SCHEDULER_LOCK_KEY, 'owner-released', 'to_timestamp(0)');

        const snapshot = await reader().read(SCHEDULER_LOCK_KEY);

        expect(snapshot.lock).toEqual({
          ownerToken: 'owner-released',
          expired: true,
        });
      });

      it('reads only the row of the key it was asked for', async () => {
        await putLock(OTHER_KEY, 'owner-of-other-job', 'to_timestamp(0)');
        await putLock(
          SCHEDULER_LOCK_KEY,
          'owner-of-scheduler',
          "now() + interval '1 hour'",
        );

        expect((await reader().read(SCHEDULER_LOCK_KEY)).lock).toEqual({
          ownerToken: 'owner-of-scheduler',
          expired: false,
        });
        expect((await reader().read(OTHER_KEY)).lock).toEqual({
          ownerToken: 'owner-of-other-job',
          expired: true,
        });
      });

      it("decides expiry on the database's clock: a process clock far ahead or far behind changes nothing", async () => {
        await putLock('live-key', 'owner-live', "now() + interval '1 hour'");
        await putLock(
          'ended-key',
          'owner-ended',
          "now() - interval '1 minute'",
        );

        for (const processClock of [
          '2100-01-01T00:00:00Z',
          '1990-01-01T00:00:00Z',
        ]) {
          jest.useFakeTimers({
            now: new Date(processClock),
            doNotFake: [...DO_NOT_FAKE],
          });
          const live = await reader().read('live-key');
          const ended = await reader().read('ended-key');
          jest.useRealTimers();

          expect(live.lock?.expired).toBe(false);
          expect(ended.lock?.expired).toBe(true);
        }
      });
    });

    describe('the database size', () => {
      it('is the size PostgreSQL reports for the database, in bytes', async () => {
        const independent = Number(
          (
            await pool.query<{ bytes: string }>(
              'SELECT pg_database_size(current_database())::text AS bytes',
            )
          ).rows[0].bytes,
        );

        const { databaseSizeBytes } = await reader().read(SCHEDULER_LOCK_KEY);

        expect(Number.isInteger(databaseSizeBytes)).toBe(true);
        // A cluster that has applied two migrations is megabytes, not kilobytes:
        // this catches a size in the wrong unit or of one table.
        expect(databaseSizeBytes).toBeGreaterThan(1_000_000);
        expect(databaseSizeBytes).toBeGreaterThan(independent * 0.5);
        expect(databaseSizeBytes).toBeLessThan(independent * 2);
      });
    });

    describe('what it costs', () => {
      it('runs one short read-only transaction: two selects, with the statement timeout set in it', async () => {
        const log: Statement[] = [];
        const recorded = new PostgresDatabaseStatusReader(
          recordingPool(pool, log),
          { schema },
        );

        await recorded.read(SCHEDULER_LOCK_KEY);

        expect(log.map((statement) => statement.text.split(' ')[0])).toEqual([
          'BEGIN',
          'SELECT',
          'SELECT',
          'SELECT',
          'COMMIT',
        ]);
        expect(log[1]).toEqual({
          text: "SELECT set_config('statement_timeout', $1, true)",
          values: ['5000ms'],
        });
        expect(log[2].text).toMatch(
          /FROM "[^"]+"\."scheduler_locks" WHERE id = \$1$/,
        );
        expect(log[2].values).toEqual([SCHEDULER_LOCK_KEY]);
        expect(log[3].text).toBe(
          'SELECT pg_database_size(current_database())::text AS bytes',
        );
        // Nothing is written and nothing is scanned: no statement but these five.
        for (const statement of log) {
          expect(statement.text).not.toMatch(
            /\b(INSERT|UPDATE|DELETE|TRUNCATE|LOCK|CREATE|DROP|ALTER)\b/i,
          );
        }
      });

      it('sets the statement timeout it was given', async () => {
        const log: Statement[] = [];
        const recorded = new PostgresDatabaseStatusReader(
          recordingPool(pool, log),
          { schema, statementTimeoutMs: 1234 },
        );

        await recorded.read(SCHEDULER_LOCK_KEY);

        expect(log[1].values).toEqual(['1234ms']);
      });

      it('gives up when the table is locked, and the next read still works once the lock is gone', async () => {
        const blocker = await pool.connect();
        try {
          await blocker.query('BEGIN');
          await blocker.query(
            `LOCK TABLE "${schema}".scheduler_locks IN ACCESS EXCLUSIVE MODE`,
          );

          const outcome = await reader({ statementTimeoutMs: 300 })
            .read(SCHEDULER_LOCK_KEY)
            .then(
              () => null,
              (error: unknown) => error,
            );

          // 57014: query_canceled, the server's answer to a statement timeout.
          expect(outcome).toMatchObject({ code: '57014' });
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
        }

        await putLock(
          SCHEDULER_LOCK_KEY,
          'owner-after',
          "now() + interval '1 hour'",
        );
        expect((await reader().read(SCHEDULER_LOCK_KEY)).lock).toEqual({
          ownerToken: 'owner-after',
          expired: false,
        });
      });
    });
  },
);
