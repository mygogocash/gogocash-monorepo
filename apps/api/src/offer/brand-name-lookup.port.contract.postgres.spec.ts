import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeBrandNameLookupPortContract } from './brand-name-lookup.port.contract';
import { PostgresBrandNameLookupAdapter } from './brand-name-lookup.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[brand-name-lookup postgres spec] skipped: ${skipReason}`);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): { query: Pool['query'] } & PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.brands AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS brand_name,
           false AS disabled
    WHERE (1 / 0) = 0;
  `);
}

describePostgres('PostgresBrandNameLookupAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  const schema = `brand_name_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
  const brokenSchema = `${schema}_broken`;
  let pg: TestPostgres;
  let rawPool: Pool;
  let schemaPool: ReturnType<typeof makeSchemaPool>;
  let brokenPool: ReturnType<typeof makeSchemaPool>;

  beforeAll(async () => {
    pg = await startTestPostgres();
    try {
      rawPool = pg.newPool(4);
      await rawPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      schemaPool = makeSchemaPool(rawPool, schema);
      await applyAllMigrations(rawPool, schema);
      await createBrokenView(rawPool, brokenSchema);
      brokenPool = makeSchemaPool(rawPool, brokenSchema);
    } catch (error) {
      await rawPool?.end().catch(() => undefined);
      await pg.stop().catch(() => undefined);
      throw error;
    }
  });

  afterAll(async () => {
    await rawPool?.end().catch(() => undefined);
    await pg?.stop().catch(() => undefined);
  });

  describeBrandNameLookupPortContract('postgres', () => ({
    port: () => new PostgresBrandNameLookupAdapter(schemaPool),
    reset: async () => {
      await schemaPool.query('TRUNCATE TABLE brands');
    },
    insertBrand: async (doc) => {
      await schemaPool.query(
        `INSERT INTO brands (id, brand_name, disabled)
           VALUES ($1, $2, $3)`,
        [
          String(doc._id).toLowerCase(),
          doc.brand_name === undefined ? null : doc.brand_name,
          doc.disabled === undefined ? null : doc.disabled,
        ],
      );
    },
    storedBrands: async () => {
      const res = await schemaPool.query<{
        id: string;
        brand_name: string | null;
        disabled: boolean | null;
      }>(`SELECT id, brand_name, disabled FROM brands ORDER BY id ASC`);
      return res.rows.map((row) => ({
        _id: row.id,
        brand_name: row.brand_name,
        disabled: row.disabled,
      }));
    },
    brokenPort: () => new PostgresBrandNameLookupAdapter(brokenPool),
  }));

  describeZones('session TimeZone=America/New_York', () => {
    it('reads enabled brand names consistently under America/New_York', async () => {
      const nyPool = makeSchemaPool(rawPool, schema, ZONE_NEW_YORK);
      const adapter = new PostgresBrandNameLookupAdapter(nyPool);
      await schemaPool.query('TRUNCATE TABLE brands');
      const id = '64b0a0000000000000000001';
      await schemaPool.query(
        `INSERT INTO brands (id, brand_name, disabled)
           VALUES ($1, $2, $3)`,
        [id, 'NY Brand', false],
      );
      await expect(
        adapter.findEnabledBrandNames([id.toUpperCase()]),
      ).resolves.toEqual([{ id, brand_name: 'NY Brand' }]);
    });
  });
});
