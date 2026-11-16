import { Kysely, PostgresDialect, sql } from 'kysely';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import type { AppChromePort } from './app-chrome.port';
import {
  describeAppChromePortContract,
  LIMIT_MS,
  limitReadBound,
} from './app-chrome.port.contract';

/**
 * #6589 Part 1: the app chrome's port on a PostgreSQL 18, running the same
 * contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from `PG18_BIN` (default:
 * Homebrew's `postgresql@18`), or the one `POSTGRES_TEST_URL` names. Without
 * either, the spec skips, as the real-MongoDB specs do without a server.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-chrome postgres spec] skipped: ${skipReason}`);
}

/** Twenty rows at 50 ms each, as in the MongoDB run. */
const SLOW_ROWS = 20;
const SLOW_MS_PER_ROW = 50;
const TABLE = 'market_app_chrome';

/** PostgreSQL's query_canceled: a statement passed its statement_timeout. */
function isStatementTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '57014'
  );
}

/**
 * A limited read makes four round trips: begin, set the limit, the read,
 * and the end (commit, or rollback after the limit error).
 */
const LIMITED_READ_ROUND_TRIPS = 4;
const ROUND_TRIP_SAMPLES = 5;
const ROUND_TRIP_SAFETY_FACTOR = 1.5;

/**
 * The time to allow for the round trips of one limited read: the median of a
 * few trivial `SELECT 1` round trips on the same pool, times the trips a
 * limited read makes, times a small safety factor. The contract refuses an
 * allowance large enough to let a limit three times too large pass.
 */
async function measureRoundTripAllowance(pool: {
  query: (text: string) => Promise<unknown>;
}): Promise<number> {
  await pool.query('SELECT 1'); // opens the connection, not measured
  const samples: number[] = [];
  for (let i = 0; i < ROUND_TRIP_SAMPLES; i += 1) {
    const started = performance.now();
    await pool.query('SELECT 1');
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  return Math.ceil(
    median * LIMITED_READ_ROUND_TRIPS * ROUND_TRIP_SAFETY_FACTOR,
  );
}

type Queryable = { query: (...args: any[]) => Promise<any> };

/**
 * Test only: a pool whose every query waits `ms` before it is sent, as a
 * server far away would. The normal run never uses it.
 */
function withLatency<T extends object>(target: T, ms: number): T {
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const wrapClient = <C extends Queryable>(client: C): C =>
    new Proxy(client, {
      get(inner, key) {
        const value = Reflect.get(inner, key, inner);
        if (key === 'query') {
          return async (...args: unknown[]) => {
            await wait();
            return (inner.query as (...a: unknown[]) => unknown)(...args);
          };
        }
        return typeof value === 'function' ? value.bind(inner) : value;
      },
    });
  return new Proxy(target, {
    get(inner, key) {
      const value = Reflect.get(inner, key, inner);
      if (key === 'connect') {
        return async (...args: unknown[]) =>
          wrapClient(await (inner as any).connect(...args));
      }
      if (key === 'query') {
        return async (...args: unknown[]) => {
          await wait();
          return (inner as any).query(...args);
        };
      }
      return typeof value === 'function' ? value.bind(inner) : value;
    },
  });
}

describePostgres('PostgresAppChromeAdapter on PostgreSQL (#6589)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let db: Kysely<unknown>;
  let slowSchema: string;
  let brokenSchema: string;
  let roundTripAllowanceMs = 0;
  let reads: { query: (text: string) => Promise<{ rows: unknown[] }> };

  const kyselyOn = (pool: ReturnType<TestPostgres['newPool']>) =>
    new Kysely<any>({ dialect: new PostgresDialect({ pool }) });

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    slowSchema = await server.createSchema('slow');
    brokenSchema = await server.createSchema('broken');
    const pool = server.newPool();
    db = kyselyOn(pool);
    reads = pool;
    roundTripAllowanceMs = await measureRoundTripAllowance(pool);
    await applyMigrationFile(db, '0001_market_app_chrome.sql', schema);
    // The slow store keeps its own rows, so a reset of the real table
    // between tests does not empty it. A view takes `SLOW_MS_PER_ROW` of
    // server time for each row it reads (a volatile `pg_sleep` in the WHERE
    // runs once for each row); `statement_timeout` interrupts the sleep.
    await applyMigrationFile(db, '0001_market_app_chrome.sql', slowSchema);
    await sql`ALTER TABLE ${sql.table(`${slowSchema}.${TABLE}`)} RENAME TO rows`.execute(
      db,
    );
    await sql
      .raw(
        `INSERT INTO "${slowSchema}".rows (market, slot, destination, updated_at, updated_by)
         SELECT 'S' || i, 'bottom_nav_4', 'quest', now(), 'contract'
         FROM generate_series(1, ${SLOW_ROWS}) AS i`,
      )
      .execute(db);
    await sql
      .raw(
        `CREATE VIEW "${slowSchema}".${TABLE} AS
         SELECT r.* FROM "${slowSchema}".rows r
         WHERE pg_sleep(${SLOW_MS_PER_ROW / 1000})::text IS NOT NULL`,
      )
      .execute(db);
    // A view every read of which fails (division by zero) and which takes no
    // write (a view like this is not updatable).
    await sql
      .raw(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT 1 / 0 AS id, ''::text AS market, ''::text AS slot,
           ''::text AS destination, ''::text AS badge,
           now() AS updated_at, ''::text AS updated_by`,
      )
      .execute(db);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAppChromePortContract('PostgreSQL', () => ({
    port: () => new PostgresAppChromeAdapter(db.withSchema(schema)),
    reset: async () => {
      await sql`TRUNCATE ${sql.table(`${schema}.${TABLE}`)}`.execute(db);
    },
    stored: async () => {
      const result = await reads.query(
        `SELECT market, slot, destination, badge, updated_at, updated_by
         FROM "${schema}".${TABLE} ORDER BY id`,
      );
      // A column with no value is a field that is not stored, as in MongoDB.
      return (result.rows as Array<Record<string, unknown>>).map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== null),
        ),
      );
    },
    brokenPort: () => new PostgresAppChromeAdapter(db.withSchema(brokenSchema)),
    slowPort: () => new PostgresAppChromeAdapter(db.withSchema(slowSchema)),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_ROWS * SLOW_MS_PER_ROW,
    roundTripAllowanceMs,
    isTimeLimitError: isStatementTimeout,
  }));

  // Only on the throwaway local server. These tests add a known delay to
  // each round trip to stand in for a remote store. On a server that is
  // really remote the delay would come on top of its own latency (seen on a
  // hosted preview database, 16 Nov 2026: about 40 ms a round trip), and the
  // tests would measure the sum.
  const describeInjectedLatency = externalPostgresConfigured()
    ? describe.skip
    : describe;
  describeInjectedLatency(
    'the limit test with a store that is far away',
    () => {
      const INJECTED_MS = 40;
      const OLD_FIXED_BOUND_MS = LIMIT_MS + 2 * SLOW_MS_PER_ROW + 150;
      let delayedDb: Kysely<any>;
      let allowance: number;

      beforeAll(async () => {
        const delayed = withLatency(server.newPool(), INJECTED_MS);
        delayedDb = kyselyOn(delayed);
        allowance = await measureRoundTripAllowance(delayed);
      });

      afterAll(async () => {
        await delayedDb?.destroy();
      });

      const timeLimitedRead = async (port: AppChromePort) => {
        const started = Date.now();
        const error = await port.listCells({ maxTimeMS: LIMIT_MS }).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        return { error, elapsed: Date.now() - started };
      };

      it('measures an allowance that follows the injected latency', () => {
        // Four trips at 40 ms, with the safety factor, is about 240 ms.
        expect(allowance).toBeGreaterThanOrEqual(
          LIMITED_READ_ROUND_TRIPS * INJECTED_MS,
        );
        expect(allowance).toBeLessThan(
          2 * LIMITED_READ_ROUND_TRIPS * INJECTED_MS,
        );
      });

      it('passes the real adapter with 40 ms on every round trip', async () => {
        const port = new PostgresAppChromeAdapter(
          delayedDb.withSchema(slowSchema),
        );
        const bound = limitReadBound(SLOW_MS_PER_ROW, allowance);
        const { error, elapsed } = await timeLimitedRead(port);
        console.info(
          `limit test with ${INJECTED_MS} ms per round trip: elapsed ${elapsed} ms, old fixed bound ${OLD_FIXED_BOUND_MS} ms, new bound ${bound} ms`,
        );
        expect(isStatementTimeout(error)).toBe(true);
        expect(elapsed).toBeLessThan(bound);
      });

      it('still fails an adapter that applies the limit three times too large', async () => {
        const real = new PostgresAppChromeAdapter(
          delayedDb.withSchema(slowSchema),
        );
        const mutant = {
          listCells: (options: { maxTimeMS?: number } = {}) =>
            real.listCells(
              options.maxTimeMS === undefined
                ? options
                : { maxTimeMS: options.maxTimeMS * 3 },
            ),
        } as AppChromePort;
        const bound = limitReadBound(SLOW_MS_PER_ROW, allowance);
        const { error, elapsed } = await timeLimitedRead(mutant);
        expect(isStatementTimeout(error)).toBe(true);
        // The contract's check is `elapsed < bound`; the mutant breaks it.
        expect(elapsed).toBeGreaterThanOrEqual(bound);
      });

      it('fails, saying the server is too far away, when the allowance would let a three times larger limit pass', () => {
        expect(limitReadBound(SLOW_MS_PER_ROW)).toBe(550);
        expect(() => limitReadBound(SLOW_MS_PER_ROW, 350)).toThrow(
          /too far away to test the limit/,
        );
      });
    },
  );

  it('keeps the chrome table and its unique (market, slot) constraint', async () => {
    const result = await reads.query(
      `SELECT conname, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = '${schema}' AND t.relname = '${TABLE}'
         AND c.contype = 'u'`,
    );
    expect(result.rows).toEqual([
      {
        conname: 'uniq_market_slot',
        definition: 'UNIQUE (market, slot)',
      },
    ]);
  });
});
