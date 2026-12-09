import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCountriesPortContract,
  type CountriesContractHarness,
} from './countries.port.contract';
import { PostgresCountriesAdapter } from './countries.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[countries postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CountriesContractHarness {
  return {
    port: () => new PostgresCountriesAdapter(pool, schema),
    brokenPort: () => new PostgresCountriesAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".countries, "${schema}".admin_regions
         RESTART IDENTITY`,
      );
    },
    async stored() {
      const res = await pool.query<{
        iso2: string;
        name: string;
        timezone: string;
        locale_ids: string[];
        payout_rails: string[];
        fee_lane: string;
        updated_at: Date;
        updated_by: string;
      }>(
        `SELECT iso2, name, timezone, locale_ids, payout_rails,
                fee_lane, updated_at, updated_by
         FROM "${schema}".countries
         ORDER BY iso2 COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        iso2: row.iso2,
        name: row.name,
        timezone: row.timezone,
        locale_ids: [...row.locale_ids],
        payout_rails: [...row.payout_rails],
        fee_lane: row.fee_lane,
        updated_at: row.updated_at,
        updated_by: row.updated_by,
      }));
    },
    async resetRegions(regions) {
      await pool.query(`TRUNCATE TABLE "${schema}".admin_regions`);
      for (const region of regions) {
        await pool.query(
          `INSERT INTO "${schema}".admin_regions (
             id, slug, label, country_codes
           ) VALUES ($1, $2, $3, $4::text[])`,
          [
            new Types.ObjectId().toHexString(),
            region.slug,
            region.label,
            region.countryCodes,
          ],
        );
      }
    },
    async storedRegions() {
      const res = await pool.query<{
        slug: string;
        label: string;
        country_codes: string[];
      }>(
        `SELECT slug, label, country_codes
         FROM "${schema}".admin_regions
         ORDER BY slug COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        slug: row.slug,
        label: row.label,
        countryCodes: [...row.country_codes],
      }));
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of ['countries', 'admin_regions']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresCountriesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('countries');
    brokenSchema = await server.createSchema('countriesbroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCountriesPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
  );

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(2);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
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

    describeCountriesPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
