import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describePayoutShadowHistogramPortContract,
  type HistogramIndex,
  type PayoutShadowHistogramContractHarness,
} from './payout-shadow-histogram.port.contract';
import { PostgresPayoutShadowHistogramAdapter } from './payout-shadow-histogram.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[payout-shadow-histogram postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'withdraw_payout_identifier_rejections';
const EXPIRES_INDEX = 'idx_withdraw_payout_id_rejections_expires_at';
const BUCKET_INDEX = 'idx_withdraw_payout_id_rejections_day_field_reason';

type StoredSqlRow = {
  id: string;
  day: string;
  dto: string;
  field: string;
  reason: string;
  count: number;
  updated_at_utc: string;
  expires_at_utc: string;
};

type PgIndexRow = {
  index_name: string;
  key_columns: string[];
  ttl_comment: string | null;
};

function toHistogramIndex(row: PgIndexRow): HistogramIndex {
  const key = Object.fromEntries(row.key_columns.map((col) => [col, 1]));
  if (row.key_columns.length === 1 && row.key_columns[0] === 'expires_at') {
    const ttlMatch = /^ttl:(\d+)$/.exec(row.ttl_comment ?? '');
    return {
      key: { expiresAt: 1 },
      forgetAfterSeconds: ttlMatch ? Number(ttlMatch[1]) : 0,
    };
  }
  return { key };
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): PayoutShadowHistogramContractHarness {
  return {
    port: () =>
      new PostgresPayoutShadowHistogramAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresPayoutShadowHistogramAdapter(getPool(), getBrokenSchema()),
    async reset() {
      const pool = getPool();
      const schema = getSchema();
      await pool.query(`TRUNCATE TABLE "${schema}".${TABLE}`);
      const existing = await pool.query<{ index_name: string }>(
        `SELECT c.relname AS index_name
         FROM pg_index ix
         JOIN pg_class c ON c.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND t.relname = $2 AND NOT ix.indisprimary`,
        [schema, TABLE],
      );
      for (const row of existing.rows) {
        await pool.query(
          `DROP INDEX IF EXISTS "${schema}"."${row.index_name}"`,
        );
      }
    },
    async store(rows) {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             id, day, dto, field, reason, count, updated_at, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)`,
          [
            row._id,
            row.day,
            row.dto,
            row.field,
            row.reason,
            row.count,
            (row.updatedAt as Date).toISOString(),
            (row.expiresAt as Date).toISOString(),
          ],
        );
      }
    },
    async stored() {
      const pool = getPool();
      const schema = getSchema();
      const res = await pool.query<StoredSqlRow>(
        `SELECT
           id, day, dto, field, reason, count,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
           to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc
         FROM "${schema}".${TABLE}
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        _id: row.id,
        count: Number(row.count),
        day: row.day,
        dto: row.dto,
        field: row.field,
        reason: row.reason,
        updatedAt: new Date(row.updated_at_utc),
        expiresAt: new Date(row.expires_at_utc),
      }));
    },
    async indexes() {
      const pool = getPool();
      const schema = getSchema();
      const res = await pool.query<PgIndexRow>(
        `SELECT
           c.relname AS index_name,
           ARRAY(
             SELECT a.attname::text
             FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_attribute a
               ON a.attrelid = t.oid AND a.attnum = k.attnum
             ORDER BY k.ord
           ) AS key_columns,
           obj_description(c.oid, 'pg_class') AS ttl_comment
         FROM pg_index ix
         JOIN pg_class c ON c.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND t.relname = $2 AND NOT ix.indisprimary
         ORDER BY c.oid ASC`,
        [schema, TABLE],
      );
      return res.rows.map(toHistogramIndex);
    },
    isStoreDownError(error: unknown) {
      return error instanceof Error;
    },
    async buildIndex(index) {
      const pool = getPool();
      const schema = getSchema();
      const keys = Object.keys(index.key);
      if (keys.length === 1 && keys[0] === 'expiresAt') {
        const ttl = index.forgetAfterSeconds ?? 0;
        await pool.query(
          `CREATE INDEX IF NOT EXISTS ${EXPIRES_INDEX} ON "${schema}".${TABLE} (expires_at)`,
        );
        await pool.query(
          `COMMENT ON INDEX "${schema}".${EXPIRES_INDEX} IS 'ttl:${ttl}'`,
        );
        return;
      }
      await pool.query(
        `CREATE INDEX IF NOT EXISTS ${BUCKET_INDEX} ON "${schema}".${TABLE} (day, field, reason)`,
      );
    },
    isIndexConflictError(error: unknown) {
      return (
        error instanceof Error &&
        /Index conflict on expires_at/.test(error.message)
      );
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".${TABLE} AS
     SELECT * FROM "${schema}".${TABLE} WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres(
  'PostgresPayoutShadowHistogramAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('shadowhist');
      brokenSchema = await server.createSchema('shadowhistbroken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, schema, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describePayoutShadowHistogramPortContract('PostgreSQL 19', () =>
      createHarness(
        () => pool,
        () => schema,
        () => brokenSchema,
      ),
    );

    describeZones(`TimeZone ${ZONE}`, () => {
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
        zonePool = server.newPool(6);
        const { rows } = await zonePool.query<{ TimeZone: string }>(
          'SHOW TimeZone',
        );
        expect(rows[0]?.TimeZone).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describePayoutShadowHistogramPortContract(`PostgreSQL 19 (${ZONE})`, () =>
        createHarness(
          () => zonePool,
          () => schema,
          () => brokenSchema,
        ),
      );
    });
  },
);
