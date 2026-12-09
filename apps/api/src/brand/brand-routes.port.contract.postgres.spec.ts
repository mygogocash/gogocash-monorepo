import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import {
  BRAND_OFFER_SELECT_SQL,
  BRAND_UTC_FMT,
  decodeBrandRouteRow,
  decodeOfferRowForBrand,
  type PgBrandOfferSqlRow,
  type PgBrandRouteSqlRow,
} from './brand-postgres.helpers';
import { describeBrandRoutesPortContract } from './brand-routes.port.contract';
import { PostgresBrandRoutesAdapter } from './brand-routes.postgres.adapter';
import {
  readAllBrandRowsPg,
  seedBrandRouteRowPg,
  seedBrandRowPg,
  seedProgramRowPg,
} from './testing/brand-postgres-seed';

/**
 * `BrandRoutesPort` on PostgreSQL 19 (`brand_routes`, `brands`, `offers` from
 * `0032`, `0033`, `0043`, `0055`, `0056`), running the shared contract (Parts 8
 * to 13) plus `America/New_York` TimeZone UTC verification and broken-view
 * checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-routes postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenBrandRoutesViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS "${brokenSchema}".brands CASCADE;
    CREATE VIEW "${brokenSchema}".brands AS
    SELECT *
    FROM (SELECT * FROM "${schema}".brands LIMIT 0) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;

    DROP TABLE IF EXISTS "${brokenSchema}".offers CASCADE;
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT *
    FROM (SELECT * FROM "${schema}".offers LIMIT 0) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;

    DROP TABLE IF EXISTS "${brokenSchema}".brand_routes CASCADE;
    CREATE VIEW "${brokenSchema}".brand_routes AS
    SELECT *
    FROM (SELECT * FROM "${schema}".brand_routes LIMIT 0) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;
  `);
}

describePostgres('PostgresBrandRoutesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let db: PgQueryExecutor;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresBrandRoutesAdapter;
  let brokenAdapter: PostgresBrandRoutesAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    db = toPgExecutor(pool);
    schema = await server.createSchema('brandroutes');
    brokenSchema = await server.createSchema('brandroutesbroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`DROP INDEX IF EXISTS "${schema}".source_1_offer_id_1`);
    await createBrokenBrandRoutesViews(pool, schema, brokenSchema);

    adapter = new PostgresBrandRoutesAdapter(pool, { schema });
    brokenAdapter = new PostgresBrandRoutesAdapter(pool, {
      schema: brokenSchema,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  async function resetAll(): Promise<void> {
    const brandRoutes = pgTable('brand_routes', schema);
    const offers = pgTable('offers', schema);
    const brands = pgTable('brands', schema);
    await db.execute(pgSql`TRUNCATE ${brandRoutes}, ${offers}, ${brands}`);
  }

  describeBrandRoutesPortContract('PostgreSQL', () => ({
    port: () => adapter,
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: resetAll,
    insert: async ({ brands, offers, routes }) => {
      for (const row of brands ?? []) {
        await seedBrandRowPg(db, schema, row);
      }
      for (const row of offers ?? []) {
        await seedProgramRowPg(db, schema, row);
      }
      for (const row of routes ?? []) {
        await seedBrandRouteRowPg(db, schema, row);
      }
    },
    stored: async (collection) => {
      if (collection === 'brands') {
        return readAllBrandRowsPg(db, schema);
      }
      if (collection === 'offers') {
        const offers = pgTable('offers', schema);
        const rows = await db.query<PgBrandOfferSqlRow>(pgSql`
          SELECT ${BRAND_OFFER_SELECT_SQL}
          FROM ${offers}
          ORDER BY id COLLATE "C" ASC
        `);
        return rows.map((row) => decodeOfferRowForBrand(row));
      }
      const routes = pgTable('brand_routes', schema);
      const rows = await db.query<PgBrandRouteSqlRow>(pgSql`
        SELECT
          id,
          brand_id,
          integration_id,
          country,
          priority,
          enabled,
          to_char(created_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS created_at_iso,
          to_char(updated_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS updated_at_iso
        FROM ${routes}
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => ({
        ...decodeBrandRouteRow(row),
        __v: 0,
      }));
    },
    idOf: (hex: string) => new Types.ObjectId(hex),
    brokenPort: () => brokenAdapter,
    isStoreDownError: (error) => sqlStateOf(error) !== undefined,
  }));

  describeZones(`session TimeZone=${ZONE}`, () => {
    it('stamps and reads route UTC timestamps identically under non-UTC session TimeZone', async () => {
      await resetAll();
      const brandId = new Types.ObjectId('646408c0ffee000000000002');
      const programId = new Types.ObjectId('646408c0ffee0000000000b2');
      await withSessionTimeZone(ZONE, async () => {
        const tzPool = server.newPool(2);
        try {
          const tzAdapter = new PostgresBrandRoutesAdapter(tzPool, { schema });
          const created = await tzAdapter.upsertRoute(
            { brandId, programId, country: 'Thailand' },
            { priority: 5, enabled: true },
            null,
          );
          expect(created?.createdAt).toBeInstanceOf(Date);
          expect(created?.updatedAt).toBeInstanceOf(Date);
          expect((created!.updatedAt as Date).getTime()).toBe(
            (created!.createdAt as Date).getTime(),
          );
        } finally {
          await tzPool.end();
        }
      });
    });
  });
});
