import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeTopBrandMembershipPortContract,
  type ConfigSeed,
  type OfferSeed,
  type StoredOffer,
  type TopBrandMembershipContractHarness,
} from './top-brand-membership.port.contract';
import { PostgresTopBrandMembershipAdapter } from './top-brand-membership.postgres.adapter';

/**
 * The top-brand membership port on PostgreSQL 19 (`0043_admin_adapter_order_and_missing_tables.sql`
 * `top_brand_configs` + `0033_offers.sql` `offers`), plus TimeZone checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[top-brand-membership postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const SEED_STAMP = '2026-11-01T05:00:00.000Z';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): TopBrandMembershipContractHarness {
  const configsTable = pgTable('top_brand_configs', schema);
  const offersTable = pgTable('offers', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresTopBrandMembershipAdapter(pool, schema),
    brokenPort: () => new PostgresTopBrandMembershipAdapter(pool, brokenSchema),
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${configsTable}, ${offersTable} RESTART IDENTITY`,
      );
    },
    seedConfigs: async (rows: readonly ConfigSeed[]) => {
      for (const row of rows) {
        await executor.execute(
          pgSql`
            INSERT INTO ${configsTable} (
              id, brands, brands_desktop, brands_mobile, version, created_at, updated_at
            ) VALUES (
              ${row.id},
              ${row.brands !== undefined ? JSON.stringify(row.brands) : null}::jsonb,
              ${row.brandsDesktop !== undefined ? JSON.stringify(row.brandsDesktop) : null}::jsonb,
              ${row.brandsMobile !== undefined ? JSON.stringify(row.brandsMobile) : null}::jsonb,
              0,
              ${SEED_STAMP}::timestamptz,
              ${SEED_STAMP}::timestamptz
            )
          `,
        );
      }
    },
    storedConfigs: async () => {
      const rows = await executor.query<{
        id: string;
        brands: unknown;
        brands_desktop: unknown;
        brands_mobile: unknown;
      }>(pgSql`
        SELECT id, brands, brands_desktop, brands_mobile
        FROM ${configsTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => ({
        id: row.id,
        ...(row.brands !== null
          ? { brands: row.brands as ConfigSeed['brands'] }
          : {}),
        ...(row.brands_desktop !== null
          ? { brandsDesktop: row.brands_desktop as ConfigSeed['brandsDesktop'] }
          : {}),
        ...(row.brands_mobile !== null
          ? { brandsMobile: row.brands_mobile as ConfigSeed['brandsMobile'] }
          : {}),
      }));
    },
    seedOffers: async (rows: readonly OfferSeed[]) => {
      for (const row of rows) {
        const offerId = Number.parseInt(row.id.slice(-8), 16);
        await executor.execute(
          pgSql`
            INSERT INTO ${offersTable} (
              id, offer_id, merchant_id, offer_name, extra_store, created_at, updated_at
            ) VALUES (
              ${row.id},
              ${offerId},
              1,
              ${row.name},
              ${row.extraStore ?? null},
              ${SEED_STAMP}::timestamptz,
              ${SEED_STAMP}::timestamptz
            )
          `,
        );
      }
    },
    storedOffers: async (): Promise<StoredOffer[]> => {
      const rows = await executor.query<{
        id: string;
        offer_name: string | null;
        extra_store: boolean | null;
      }>(pgSql`
        SELECT id, offer_name, extra_store
        FROM ${offersTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => ({
        id: row.id,
        name: String(row.offer_name),
        extraStore: row.extra_store === true,
      }));
    },
    offerSnapshots: async (): Promise<unknown[]> =>
      executor.query<{
        id: string;
        offer_name: string | null;
        extra_store: boolean | null;
        updated_at_utc: string | null;
      }>(pgSql`
        SELECT
          id,
          offer_name,
          extra_store,
          to_char(updated_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS updated_at_utc
        FROM ${offersTable}
        ORDER BY id ASC
      `),
  };
}

describe('PostgresTopBrandMembershipAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgConnection;
    expect(
      () => new PostgresTopBrandMembershipAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres('PostgresTopBrandMembershipAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('topbrandmembership');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".top_brand_configs AS
      SELECT (1 / 0)::text AS id,
             0::bigint AS seq,
             ''::text AS market,
             false AS market_is_null,
             '[]'::jsonb AS brands,
             '[]'::jsonb AS brands_desktop,
             '[]'::jsonb AS brands_mobile,
             0::integer AS version,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS id,
             false AS extra_store,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeTopBrandMembershipPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describe('PostgreSQL-specific upsert defaults', () => {
    it('sets market TH, version 0, and timestamps when replaceLists inserts a new config row', async () => {
      const h = harness(pool, schema, brokenSchema);
      await h.reset();

      const entry = { offerId: '665f0c0ffee0000000000a01', cashback: '' };
      await h.port().replaceLists({
        brands: [entry],
        brandsDesktop: [entry],
        brandsMobile: [entry],
      });

      const configsTable = pgTable('top_brand_configs', schema);
      const rows = await toPgPoolExecutor(pool).query<{
        id: string;
        market: string | null;
        market_is_null: boolean | null;
        version: number | null;
        created_at_utc: string | null;
        updated_at_utc: string | null;
      }>(pgSql`
        SELECT
          id,
          market,
          market_is_null,
          version,
          to_char(created_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS created_at_utc,
          to_char(updated_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS updated_at_utc
        FROM ${configsTable}
      `);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toMatch(/^[0-9a-f]{24}$/);
      expect(rows[0].market).toBe('TH');
      expect(rows[0].market_is_null).toBe(false);
      expect(rows[0].version).toBe(0);
      expect(rows[0].created_at_utc).toBeTruthy();
      expect(rows[0].updated_at_utc).toBeTruthy();
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeTopBrandMembershipPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
