import { Kysely, PostgresDialect, sql } from 'kysely';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import { describeAppChromePortContract } from './app-chrome.port.contract';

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

describePostgres('PostgresAppChromeAdapter on PostgreSQL (#6589)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let db: Kysely<unknown>;
  let slowSchema: string;
  let brokenSchema: string;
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
    isTimeLimitError: isStatementTimeout,
  }));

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
