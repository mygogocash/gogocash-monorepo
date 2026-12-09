import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeProblemReportPortContract } from './problem-report.port.contract';
import { PostgresProblemReportAdapter } from './problem-report.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[problem-report postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const SETTINGS = 'problem_report_settings';
const RECORDS = 'problem_report_records';
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type StoredSettingsRow = {
  id: string;
  email: string | null;
  updated_by: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
};

type StoredRecordRow = {
  admin_id: string;
  route: string;
  error_code: string | null;
  request_id: string | null;
};

describePostgres('PostgresProblemReportAdapter on PostgreSQL 19 (0051)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('probrep');
    brokenSchema = await server.createSchema('probrepbroken');
    pool = server.newPool(2);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(
      pool,
      '0051_platform_ops_and_misc_tables.sql',
      schema,
    );
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${SETTINGS} AS
      SELECT 'singleton'::text AS id,
             NULL::text AS email,
             NULL::text AS updated_by,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${RECORDS} AS
      SELECT ''::text AS id,
             ''::text AS admin_id,
             ''::text AS route,
             NULL::text AS error_code,
             NULL::text AS request_id,
             now() AS created_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  async function storedSettingsRows(): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query<StoredSettingsRow>(`
      SELECT id, email, updated_by,
             to_char(created_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS created_at_utc,
             to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS updated_at_utc
      FROM "${schema}".${SETTINGS}
      ORDER BY id
    `);
    return result.rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.email !== null || row.updated_by !== null) {
        out.email = row.email;
      }
      if (row.updated_by !== null) out.updated_by = row.updated_by;
      if (row.created_at_utc !== null) {
        out.createdAt = new Date(row.created_at_utc);
      }
      if (row.updated_at_utc !== null) {
        out.updatedAt = new Date(row.updated_at_utc);
      }
      return out;
    });
  }

  describeProblemReportPortContract('PostgreSQL', () => ({
    port: () => new PostgresProblemReportAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${SETTINGS}, "${schema}".${RECORDS}`,
      );
    },
    storedSettings: storedSettingsRows,
    storedRecords: async () => {
      const result = await pool.query<StoredRecordRow>(`
        SELECT admin_id, route, error_code, request_id
        FROM "${schema}".${RECORDS}
        ORDER BY id
      `);
      return result.rows;
    },
    storeSettingsRaw: async (row) => {
      const id =
        typeof row._id === 'string' ? row._id : randomBytes(12).toString('hex');
      const email = typeof row.email === 'string' ? row.email : null;
      const updatedBy =
        typeof row.updated_by === 'string' ? row.updated_by : null;
      const createdAt =
        row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
      const updatedAt =
        row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;
      await pool.query(
        `INSERT INTO "${schema}".${SETTINGS} (id, email, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
        [id, email, updatedBy, createdAt, updatedAt],
      );
    },
    brokenPort: () => new PostgresProblemReportAdapter(pool, brokenSchema),
  }));

  describeZones(
    `ProblemReportPort on PostgreSQL with server TimeZone=${ZONE}`,
    () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(2);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      it('round-trips updatedAt in UTC under non-UTC server TimeZone', async () => {
        await zonePool.query(`TRUNCATE "${schema}".${SETTINGS}`);
        const updatedAt = new Date('2026-11-09T03:00:00.123Z');
        await zonePool.query(
          `INSERT INTO "${schema}".${SETTINGS} (id, email, updated_by, updated_at)
           VALUES ('singleton', 'ops@gogocash.co', 'admin-1', $1::timestamptz)`,
          [updatedAt.toISOString()],
        );
        const found = await new PostgresProblemReportAdapter(
          zonePool,
          schema,
        ).findSettings();
        expect(found?.updatedAt).toEqual(updatedAt);
      });
    },
  );
});
