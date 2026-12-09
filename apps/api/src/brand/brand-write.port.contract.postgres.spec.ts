import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeBrandWritePortContract } from './brand-write.port.contract';
import {
  BrandSchemaValidationError,
  PostgresBrandWriteAdapter,
} from './brand-write.postgres.adapter';

/**
 * `BrandWritePort` on PostgreSQL 19 (`0032_brands.sql`), running the shared
 * contract plus PostgreSQL-specific `America/New_York` TimeZone UTC pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-write postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type BrandDbRow = {
  id: string;
  brand_name: string | null;
  brand_slug: string | null;
  former_slugs: string[] | null;
  default_country: string | null;
  is_global: boolean | null;
  countries: string[] | null;
  logo: string | null;
  logo_asset: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  banner: string | null;
  banner_asset: unknown;
  description: string | null;
  categories: string[] | null;
  shop_slug: string | null;
  shop_status: string | null;
  shop_visible: boolean | null;
  fulfillment_owner: string | null;
  support_email: string | null;
  support_url: string | null;
  return_policy: string | null;
  shipping_policy: string | null;
  disabled: boolean | null;
  route_mode: string | null;
  main_links: unknown;
  program_orders: unknown;
  switched_off: unknown;
  created_at_iso: string | null;
  updated_at_iso: string | null;
};

async function createBrokenBrandsView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".brands AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS brand_name,
           (1 / 0)::text AS brand_slug,
           ARRAY[]::text[] AS former_slugs,
           (1 / 0)::text AS default_country,
           ((1 / 0) = 0) AS is_global,
           ARRAY[]::text[] AS countries,
           (1 / 0)::text AS logo,
           '{}'::jsonb AS logo_asset,
           (1 / 0)::text AS logo_circle,
           '{}'::jsonb AS logo_circle_asset,
           (1 / 0)::text AS banner,
           '{}'::jsonb AS banner_asset,
           (1 / 0)::text AS description,
           ARRAY[]::text[] AS categories,
           (1 / 0)::text AS shop_slug,
           (1 / 0)::text AS shop_status,
           ((1 / 0) = 0) AS shop_visible,
           (1 / 0)::text AS fulfillment_owner,
           (1 / 0)::text AS support_email,
           (1 / 0)::text AS support_url,
           (1 / 0)::text AS return_policy,
           (1 / 0)::text AS shipping_policy,
           ((1 / 0) = 0) AS disabled,
           (1 / 0)::text AS route_mode,
           '[]'::jsonb AS main_links,
           '[]'::jsonb AS program_orders,
           '{}'::jsonb AS switched_off,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

function idHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Invalid ObjectId value: ${String(value)}`);
}

function toTimestampIso(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function fromDbRow(row: BrandDbRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  const scalarFields = [
    'brand_name',
    'brand_slug',
    'former_slugs',
    'default_country',
    'is_global',
    'countries',
    'logo',
    'logo_asset',
    'logo_circle',
    'logo_circle_asset',
    'banner',
    'banner_asset',
    'description',
    'categories',
    'shop_slug',
    'shop_status',
    'shop_visible',
    'fulfillment_owner',
    'support_email',
    'support_url',
    'return_policy',
    'shipping_policy',
    'disabled',
    'route_mode',
    'main_links',
    'program_orders',
    'switched_off',
  ] as const;
  for (const field of scalarFields) {
    const val = row[field];
    if (val !== null && val !== undefined) {
      out[field] = val;
    }
  }
  if (row.created_at_iso !== null) {
    out.createdAt = new Date(row.created_at_iso);
  }
  if (row.updated_at_iso !== null) {
    out.updatedAt = new Date(row.updated_at_iso);
  }
  return out;
}

describePostgres('PostgresBrandWriteAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandwrite');
    brokenSchema = await server.createSchema('brandwritebroken');
    pool = server.newPool(4);
    await applyMigrationFile(pool, '0032_brands.sql', schema);
    await createBrokenBrandsView(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => {
    const table = () => pgTable('brands', schema);
    return {
      port: () => new PostgresBrandWriteAdapter(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(`TRUNCATE "${schema}".brands`);
      },
      insert: async (rows: Array<Record<string, unknown>>) => {
        const exec = toPgExecutor(pool);
        for (const row of rows) {
          const id = idHex(row._id);
          await exec.execute(pgSql`
            INSERT INTO ${table()} (
              id, brand_name, brand_slug, former_slugs, default_country,
              is_global, countries, logo, logo_asset, logo_circle,
              logo_circle_asset, banner, banner_asset, description, categories,
              shop_slug, shop_status, shop_visible, fulfillment_owner,
              support_email, support_url, return_policy, shipping_policy,
              disabled, route_mode, main_links, program_orders, switched_off,
              created_at, updated_at
            ) VALUES (
              ${id},
              ${(row.brand_name as string | undefined) ?? null},
              ${(row.brand_slug as string | undefined) ?? null},
              ${(row.former_slugs as string[] | undefined) ?? null}::text[],
              ${(row.default_country as string | undefined) ?? null},
              ${(row.is_global as boolean | undefined) ?? null},
              ${(row.countries as string[] | undefined) ?? null}::text[],
              ${(row.logo as string | undefined) ?? null},
              ${row.logo_asset ? JSON.stringify(row.logo_asset) : null}::jsonb,
              ${(row.logo_circle as string | undefined) ?? null},
              ${row.logo_circle_asset ? JSON.stringify(row.logo_circle_asset) : null}::jsonb,
              ${(row.banner as string | undefined) ?? null},
              ${row.banner_asset ? JSON.stringify(row.banner_asset) : null}::jsonb,
              ${(row.description as string | undefined) ?? null},
              ${(row.categories as string[] | undefined) ?? null}::text[],
              ${(row.shop_slug as string | undefined) ?? null},
              ${(row.shop_status as string | undefined) ?? null},
              ${(row.shop_visible as boolean | undefined) ?? null},
              ${(row.fulfillment_owner as string | undefined) ?? null},
              ${(row.support_email as string | undefined) ?? null},
              ${(row.support_url as string | undefined) ?? null},
              ${(row.return_policy as string | undefined) ?? null},
              ${(row.shipping_policy as string | undefined) ?? null},
              ${(row.disabled as boolean | undefined) ?? null},
              ${(row.route_mode as string | undefined) ?? null},
              ${row.main_links ? JSON.stringify(row.main_links) : null}::jsonb,
              ${row.program_orders ? JSON.stringify(row.program_orders) : null}::jsonb,
              ${row.switched_off ? JSON.stringify(row.switched_off) : null}::jsonb,
              ${toTimestampIso(row.createdAt)}::timestamptz,
              ${toTimestampIso(row.updatedAt)}::timestamptz
            )
          `);
        }
      },
      stored: async () => {
        const res = await pool.query<BrandDbRow>(
          `SELECT id, brand_name, brand_slug, former_slugs, default_country,
                  is_global, countries, logo, logo_asset, logo_circle,
                  logo_circle_asset, banner, banner_asset, description,
                  categories, shop_slug, shop_status, shop_visible,
                  fulfillment_owner, support_email, support_url, return_policy,
                  shipping_policy, disabled, route_mode, main_links,
                  program_orders, switched_off,
                  to_char(created_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS created_at_iso,
                  to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS updated_at_iso
           FROM "${schema}".brands
           ORDER BY id COLLATE "C" ASC`,
        );
        return res.rows.map(fromDbRow);
      },
      idOf: (hex: string) => new Types.ObjectId(hex),
      brokenPort: () => new PostgresBrandWriteAdapter(pool, brokenSchema),
      isStoreDownError: (error: unknown) => sqlStateOf(error) !== undefined,
      isStoreDuplicate: (error: unknown) => isPgUniqueViolation(error),
      isRefusedValue: (error: unknown) =>
        error instanceof BrandSchemaValidationError ||
        sqlStateOf(error) === '23514' ||
        sqlStateOf(error) === '22P02',
      omitVersion: true,
    };
  };

  describeBrandWritePortContract('PostgreSQL', makeHarness);

  describeZones(
    `PostgreSQL TimeZone (${ZONE}) preserves UTC brand timestamps`,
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

      it('stores and reads createdAt and updatedAt in exact UTC under non-UTC server TimeZone', async () => {
        const adapter = new PostgresBrandWriteAdapter(zonePool, schema);
        const id = new Types.ObjectId('646416c0ffee000000000099');
        const created = await adapter.createBrand(
          {
            _id: id,
            brand_name: 'Zone Brand',
            brand_slug: 'zone-brand',
          },
          null,
        );
        const committed = await adapter.committedBrand(id);

        expect(created.createdAt).toBeInstanceOf(Date);
        expect(created.updatedAt).toBeInstanceOf(Date);
        expect(committed?.createdAt?.toISOString()).toBe(
          created.createdAt?.toISOString(),
        );
        expect(committed?.updatedAt?.toISOString()).toBe(
          created.updatedAt?.toISOString(),
        );
      });
    },
  );

  it('executes createBrand + setBrandMedia inside a PostgresTransactionAdapter (TRANSACTION_PORT_PROVIDER) run', async () => {
    const adapter = new PostgresBrandWriteAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const id = new Types.ObjectId('646416c0ffee000000000098');

    const created = await txAdapter.run(async (tx) => {
      await adapter.createBrand(
        {
          _id: id,
          brand_name: 'Tx Parity Brand',
          brand_slug: 'tx-parity-brand',
        },
        tx,
      );
      return adapter.setBrandMedia(
        id,
        { logo: 'https://cdn.example/tx.png' },
        tx,
      );
    });

    expect(created?._id).toStrictEqual(id);
    expect(created?.logo).toBe('https://cdn.example/tx.png');
    const committed = await adapter.committedBrand(id);
    expect(committed?.logo).toBe('https://cdn.example/tx.png');
  });
});
