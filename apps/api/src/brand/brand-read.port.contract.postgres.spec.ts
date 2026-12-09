import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeBrandReadPortContract } from './brand-read.port.contract';
import { PostgresBrandReadAdapter } from './brand-read.postgres.adapter';
import {
  seedBrandRouteRowPg,
  seedBrandRowPg,
  seedFeeRateRowPg,
  seedProgramRowPg,
} from './testing/brand-postgres-seed';

/**
 * `BrandReadPort` on PostgreSQL 19 (`brands`, `offers`, `fee_rates`,
 * `brand_routes`), running the shared contract (Parts 4, 6, 7, 21, K4, K5) plus
 * `America/New_York` TimeZone UTC verification and broken-view checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenBrandReadViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS "${brokenSchema}".brands CASCADE;
    CREATE VIEW "${brokenSchema}".brands AS
    SELECT *
    FROM (
      SELECT * FROM "${schema}".brands LIMIT 0
    ) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;

    DROP TABLE IF EXISTS "${brokenSchema}".offers CASCADE;
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT *
    FROM (
      SELECT * FROM "${schema}".offers LIMIT 0
    ) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;

    DROP TABLE IF EXISTS "${brokenSchema}".fee_rates CASCADE;
    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT *
    FROM (
      SELECT * FROM "${schema}".fee_rates LIMIT 0
    ) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;

    DROP TABLE IF EXISTS "${brokenSchema}".brand_routes CASCADE;
    CREATE VIEW "${brokenSchema}".brand_routes AS
    SELECT *
    FROM (
      SELECT * FROM "${schema}".brand_routes LIMIT 0
    ) AS _empty
    RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
    WHERE (_v.n / (_v.n - 1)) = 1;
  `);
}

describePostgres('PostgresBrandReadAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let db: PgQueryExecutor;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresBrandReadAdapter;
  let brokenAdapter: PostgresBrandReadAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    db = toPgExecutor(pool);
    schema = await server.createSchema('brandread');
    brokenSchema = await server.createSchema('brandreadbroken');
    await applyAllMigrations(pool, schema);
    await createBrokenBrandReadViews(pool, schema, brokenSchema);

    adapter = new PostgresBrandReadAdapter(pool, { schema });
    brokenAdapter = new PostgresBrandReadAdapter(pool, {
      schema: brokenSchema,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  async function resetAll(): Promise<void> {
    const brands = pgTable('brands', schema);
    const offers = pgTable('offers', schema);
    const feeRates = pgTable('fee_rates', schema);
    const brandRoutes = pgTable('brand_routes', schema);
    await db.execute(
      pgSql`TRUNCATE ${brandRoutes}, ${feeRates}, ${offers}, ${brands}`,
    );
  }

  describeBrandReadPortContract('PostgreSQL', () => ({
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: resetAll,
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
    storeFeeRates: async (...rows) => {
      for (const row of rows) {
        await seedFeeRateRowPg(db, schema, row);
      }
    },
    storeRoutes: async (...rows) => {
      for (const row of rows) {
        await seedBrandRouteRowPg(db, schema, row);
      }
    },
    inAbortedTransaction: async (brand, fn, programs = []) => {
      const abort = new Error('aborted transaction marker');
      let result: unknown;
      await new DirectPgTransactionAdapter(pool)
        .run(async (tx) => {
          const txExec = pgDirectExecutorOf(tx);
          if (brand) {
            await seedBrandRowPg(txExec, schema, brand);
          }
          for (const program of programs) {
            await seedProgramRowPg(txExec, schema, program);
          }
          result = await fn(tx);
          throw abort;
        })
        .catch((err: unknown) => {
          if (err !== abort) throw err;
        });
      return result as never;
    },
  }));

  describeZones(`session TimeZone=${ZONE}`, () => {
    it('projects brand and route UTC timestamps identically under non-UTC session TimeZone', async () => {
      await resetAll();
      const brandId = new Types.ObjectId('6464070000000000000000f1');
      const programId = new Types.ObjectId('6464070000000000000000f2');
      const routeId = new Types.ObjectId('6464070000000000000000f3');
      const stamp = new Date('2026-11-15T05:12:34.567Z');

      await seedBrandRowPg(db, schema, {
        _id: brandId,
        brand_name: 'TZ Brand',
        brand_slug: 'tz-brand',
        disabled: false,
        createdAt: stamp,
        updatedAt: stamp,
      });
      await seedBrandRouteRowPg(db, schema, {
        _id: routeId,
        brand_id: brandId,
        integration_id: programId,
        country: 'TH',
        priority: 1,
        enabled: true,
        createdAt: stamp,
        updatedAt: stamp,
      });

      await withSessionTimeZone(ZONE, async () => {
        const tzPool = server.newPool(2);
        try {
          const tzAdapter = new PostgresBrandReadAdapter(tzPool, { schema });
          const detail = await tzAdapter.findBrandDetail(brandId);
          expect(detail).toBeDefined();
          expect((detail!.createdAt as Date).toISOString()).toBe(
            stamp.toISOString(),
          );
          expect((detail!.updatedAt as Date).toISOString()).toBe(
            stamp.toISOString(),
          );

          const routes = await tzAdapter.listBrandRoutes(brandId);
          expect(routes).toHaveLength(1);
          expect((routes[0]!.createdAt as Date).toISOString()).toBe(
            stamp.toISOString(),
          );
        } finally {
          await tzPool.end();
        }
      });
    });
  });
});
