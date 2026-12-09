import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeBrandCountriesPortContract } from './brand-countries.port.contract';
import { PostgresBrandCountriesAdapter } from './brand-countries.postgres.adapter';
import {
  readAllBrandRowsPg,
  seedBrandRowPg,
  seedProgramRowPg,
} from './testing/brand-postgres-seed';

/**
 * `BrandCountriesPort` on PostgreSQL 19 (`brands` + `offers` from `0032`,
 * `0033`, `0043`, `0055`, `0056`), running the shared contract plus
 * broken-view failure checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-countries postgres spec] skipped: ${skipReason}`);
}

describePostgres('PostgresBrandCountriesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let db: PgQueryExecutor;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresBrandCountriesAdapter;
  let brokenAdapter: PostgresBrandCountriesAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    db = toPgExecutor(pool);
    schema = await server.createSchema('brandcountries');
    brokenSchema = await server.createSchema('brandcountriesbroken');
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, brokenSchema);

    await pool.query(`
      DROP TABLE IF EXISTS "${brokenSchema}".brands CASCADE;
      CREATE VIEW "${brokenSchema}".brands AS
      SELECT
        ''::text AS id,
        ''::text AS brand_name,
        ''::text AS brand_slug,
        '{}'::text[] AS former_slugs,
        ''::text AS default_country,
        false::boolean AS is_global,
        '{}'::text[] AS countries,
        ''::text AS countries_kind,
        'null'::jsonb AS countries_raw,
        ''::text AS shop_slug,
        '{}'::text[] AS stored_null_keys
      FROM (VALUES (1)) AS _v(n)
      WHERE (_v.n / (_v.n - 1)) = 1;

      DROP TABLE IF EXISTS "${brokenSchema}".offers CASCADE;
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT
        ''::text AS id,
        ''::text AS brand_id,
        ''::text AS brand_id_kind,
        'null'::jsonb AS countries_iso,
        ''::text AS countries,
        ''::text AS countries_kind,
        false::boolean AS is_global,
        '{}'::text[] AS stored_null_keys
      FROM (VALUES (1)) AS _v(n)
      WHERE (_v.n / (_v.n - 1)) = 1;
    `);

    adapter = new PostgresBrandCountriesAdapter(pool, { schema });
    brokenAdapter = new PostgresBrandCountriesAdapter(pool, {
      schema: brokenSchema,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  describeBrandCountriesPortContract('PostgreSQL', () => ({
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      const brands = pgTable('brands', schema);
      const offers = pgTable('offers', schema);
      await db.execute(pgSql`TRUNCATE ${brands}, ${offers}`);
    },
    storeBrands: async (...rows) => {
      for (const row of rows) {
        await seedBrandRowPg(db, schema, row);
      }
    },
    storePrograms: async (...rows) => {
      for (const row of rows) {
        await seedProgramRowPg(db, schema, row);
      }
    },
    storedBrands: () => readAllBrandRowsPg(db, schema),
    run: (fn) => new DirectPgTransactionAdapter(pool).run(fn),
  }));
});
