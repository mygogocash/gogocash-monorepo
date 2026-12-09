import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import type { AdminLoginStreak } from './admin-login-lockout.port';
import {
  describeAdminLoginLockoutPortContract,
  type StreakIndex,
} from './admin-login-lockout.port.contract';
import { PostgresAdminLoginLockoutAdapter } from './admin-login-lockout.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-login-lockout postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;

type FailureSqlRow = {
  id: string;
  account: string | null;
  failures: number | string;
  locked_until: string | null;
  expires_at: string;
};

describePostgres('PostgresAdminLoginLockoutAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('lockout');
    brokenSchema = await server.createSchema('lockoutbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".admin_login_failures AS
         SELECT ''::text AS id, ''::text AS account,
                0::integer AS failures,
                now() AS locked_until,
                now() AS expires_at,
                NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminLoginLockoutPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminLoginLockoutAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".admin_login_failures`);
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".admin_login_failures_expires_at_idx`,
      );
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".admin_login_failures_account_idx`,
      );
    },
    store: async (rows: AdminLoginStreak[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".admin_login_failures (id, account, failures, locked_until, expires_at)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
          [
            row._id,
            row.account ?? null,
            row.failures,
            asIsoOrNull(row.lockedUntil),
            asIsoOrNull(row.expiresAt),
          ],
        );
      }
    },
    stored: async () => {
      const result = await pool.query<FailureSqlRow>(
        `SELECT id, account, failures, ${utcCol('locked_until')}, ${utcCol('expires_at')}
         FROM "${schema}".admin_login_failures
         ORDER BY ctid ASC`,
      );
      return result.rows.map((row) => ({
        _id: row.id,
        ...(row.account !== null ? { account: row.account } : {}),
        failures: Number(row.failures),
        lockedUntil:
          row.locked_until !== null ? new Date(row.locked_until) : null,
        expiresAt: new Date(row.expires_at),
      }));
    },
    indexes: async () => {
      const result = await pool.query<{ name: string; columns: string[] }>(
        `SELECT c.relname AS name,
                ARRAY(
                  SELECT a.attname::text
                  FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a
                    ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                  ORDER BY k.ord
                ) AS columns
         FROM pg_index ix
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_class c ON c.oid = ix.indexrelid
         WHERE n.nspname = $1
           AND t.relname = 'admin_login_failures'
           AND NOT ix.indisprimary
         ORDER BY ix.indexrelid ASC`,
        [schema],
      );
      return result.rows.map((row): StreakIndex => {
        if (row.columns.length === 1 && row.columns[0] === 'expires_at') {
          return { key: { expiresAt: 1 }, forgetAfterSeconds: 0 };
        }
        if (row.columns.length === 1 && row.columns[0] === 'account') {
          return { key: { account: 1 } };
        }
        return { key: Object.fromEntries(row.columns.map((c) => [c, 1])) };
      });
    },
    brokenPort: () => new PostgresAdminLoginLockoutAdapter(pool, brokenSchema),
    isStoreDownError: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000' || code === '42809';
    },
  }));

  it('preserves UTC streak instants under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminLoginLockoutAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".admin_login_failures`);

    const lockedUntil = new Date('2099-11-23T05:01:00.123Z');
    const expiresAt = new Date('2099-11-24T05:00:00.456Z');
    await tzAdapter.insertStreak('tz-streak', {
      account: 'acct-1',
      failures: 2,
      lockedUntil,
      expiresAt,
    });
    const found = await tzAdapter.findStreak('tz-streak');
    expect(found?.lockedUntil?.toISOString()).toBe(lockedUntil.toISOString());
    expect(found?.expiresAt.toISOString()).toBe(expiresAt.toISOString());
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminLoginLockoutAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
