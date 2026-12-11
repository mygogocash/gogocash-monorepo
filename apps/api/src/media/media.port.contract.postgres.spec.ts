import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeMediaPortContract } from './media.port.contract';
import { PostgresMediaAdapter } from './media.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[media postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'media_original_archive';
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type StoredRow = {
  object_key: string;
  served_url: string;
  folder: string;
  drive_file_id: string;
  drive_url: string;
  content_type: string | null;
  sha256: string | null;
  created_at_utc: string;
  updated_at_utc: string;
};

describePostgres('PostgresMediaAdapter on PostgreSQL 19 (0051)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('media');
    brokenSchema = await server.createSchema('mediabroken');
    pool = server.newPool(2);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(
      pool,
      '0051_platform_ops_and_misc_tables.sql',
      schema,
    );
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${TABLE} AS
      SELECT ''::text AS id,
             ''::text AS object_key,
             ''::text AS served_url,
             ''::text AS folder,
             ''::text AS drive_file_id,
             ''::text AS drive_url,
             NULL::text AS content_type,
             NULL::text AS sha256,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  async function storedRows(): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query<StoredRow>(`
      SELECT object_key, served_url, folder, drive_file_id, drive_url,
             content_type, sha256,
             to_char(created_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS created_at_utc,
             to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS updated_at_utc
      FROM "${schema}".${TABLE}
      ORDER BY id
    `);
    return result.rows.map((row) => ({
      object_key: row.object_key,
      served_url: row.served_url,
      folder: row.folder,
      drive_file_id: row.drive_file_id,
      drive_url: row.drive_url,
      ...(row.content_type !== null ? { content_type: row.content_type } : {}),
      ...(row.sha256 !== null ? { sha256: row.sha256 } : {}),
      createdAt: new Date(row.created_at_utc),
      updatedAt: new Date(row.updated_at_utc),
    }));
  }

  describeMediaPortContract('PostgreSQL', () => ({
    port: () => new PostgresMediaAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: storedRows,
    brokenPort: () => new PostgresMediaAdapter(pool, brokenSchema),
  }));

  describeZones(`MediaPort on PostgreSQL with server TimeZone=${ZONE}`, () => {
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

    it('writes createdAt/updatedAt in UTC regardless of server TimeZone', async () => {
      await zonePool.query(`TRUNCATE "${schema}".${TABLE}`);
      const before = Date.now();
      await new PostgresMediaAdapter(zonePool, schema).upsertOriginal({
        object_key: 'brands/tz-check.webp',
        served_url: 'https://media.gogocash.co/brands/tz-check.webp',
        folder: 'brands',
        drive_file_id: 'drive-tz',
        drive_url: 'https://drive.google.com/uc?id=drive-tz',
      });
      const after = Date.now();
      const [row] = await storedRows();
      expect((row.createdAt as Date).getTime()).toBeGreaterThanOrEqual(
        before - 10,
      );
      expect((row.createdAt as Date).getTime()).toBeLessThanOrEqual(after + 10);
    });
  });
});
