import { randomBytes } from 'node:crypto';

import type { ClientSession } from 'mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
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

import { describeCatalogProductSlugPortContract } from './catalog-product-slug.port.contract';
import {
  describeCatalogProductWritesPortContract,
  type CatalogProductWritesContractHarness,
} from './catalog-product-writes.port.contract';
import {
  describeCatalogProductsPortContract,
  type CatalogProductsContractHarness,
} from './catalog-products.port.contract';
import {
  CATALOG_PRODUCT_OPTIONAL_KEYS,
  PostgresCatalogProductsAdapter,
} from './catalog-products.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[catalog-products postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const KNOWN_STORAGE_KEYS = new Set<string>([
  '_id',
  'title',
  'slug',
  'description',
  'brand_id',
  'offer_id',
  'shop_slug',
  'default_sku',
  'price_amount',
  'currency',
  'inventory_quantity',
  'reserved_quantity',
  'images',
  'variants',
  'tags',
  'status',
  'published_at',
  'scheduled_start_at',
  'scheduled_end_at',
  'seo_title',
  'seo_description',
  'created_by',
  'updated_by',
  'createdAt',
  'updatedAt',
  '__v',
]);

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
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
    CREATE VIEW ${qSchema}.catalog_products AS
    SELECT (1 / 0)::text AS id,
           ''::text AS title,
           ''::text AS slug,
           NULL::text AS description,
           ''::text AS brand_id,
           NULL::text AS offer_id,
           NULL::text AS shop_slug,
           ''::text AS default_sku,
           0::numeric AS price_amount,
           'THB'::text AS currency,
           0::integer AS inventory_quantity,
           0::integer AS reserved_quantity,
           '{}'::text[] AS images,
           '[]'::jsonb AS variants,
           '{}'::text[] AS tags,
           'draft'::text AS status,
           NULL::timestamptz AS published_at,
           NULL::timestamptz AS scheduled_start_at,
           NULL::timestamptz AS scheduled_end_at,
           NULL::text AS seo_title,
           NULL::text AS seo_description,
           NULL::text AS created_by,
           NULL::text AS updated_by,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::integer AS version,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

async function seedProducts(
  conn: PgConnection,
  schema: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const table = pgTable('catalog_products', schema);
  const exec = toPgPoolExecutor({
    query: conn.query as Pool['query'],
    connect: async () => {
      throw new Error('connect not used');
    },
  });
  for (const row of rows) {
    const absent: string[] = [];
    const nulls: string[] = [];
    const legacy: Record<string, unknown> = {};

    for (const key of CATALOG_PRODUCT_OPTIONAL_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(row, key)) {
        absent.push(key);
      } else if (row[key] === null) {
        nulls.push(key);
      }
    }
    for (const [key, val] of Object.entries(row)) {
      if (!KNOWN_STORAGE_KEYS.has(key)) {
        legacy[key] = val;
      }
    }

    const extra: Record<string, unknown> = { ...legacy };
    if (absent.length > 0) extra.__absent_keys = absent;
    if (nulls.length > 0) extra.__null_keys = nulls;

    const id = String(row._id);
    const brandId = String(row.brand_id);
    const offerId =
      row.offer_id !== undefined && row.offer_id !== null
        ? String(row.offer_id)
        : null;
    const invQty =
      typeof row.inventory_quantity === 'number' ? row.inventory_quantity : 0;
    const resQty =
      typeof row.reserved_quantity === 'number' ? row.reserved_quantity : 0;
    const images = Array.isArray(row.images) ? row.images.map(String) : [];
    const variants = Array.isArray(row.variants) ? row.variants : [];
    const tags = Array.isArray(row.tags) ? row.tags.map(String) : [];
    const status = typeof row.status === 'string' ? row.status : 'draft';
    const toIso = (v: unknown) =>
      v instanceof Date
        ? v.toISOString()
        : typeof v === 'string'
          ? new Date(v).toISOString()
          : null;

    await exec.query(pgSql`
      INSERT INTO ${table} (
        id, title, slug, description, brand_id, offer_id, shop_slug,
        default_sku, price_amount, currency, inventory_quantity, reserved_quantity,
        images, variants, tags, status,
        published_at, scheduled_start_at, scheduled_end_at,
        seo_title, seo_description, created_by, updated_by,
        created_at, updated_at, version, extra
      ) VALUES (
        ${id},
        ${String(row.title)},
        ${String(row.slug)},
        ${row.description !== undefined && row.description !== null ? String(row.description) : null},
        ${brandId},
        ${offerId},
        ${row.shop_slug !== undefined && row.shop_slug !== null ? String(row.shop_slug) : null},
        ${String(row.default_sku)},
        ${Number(row.price_amount)},
        ${String(row.currency)},
        ${invQty},
        ${resQty},
        ${images}::text[],
        ${JSON.stringify(variants)}::jsonb,
        ${tags}::text[],
        ${status},
        ${toIso(row.published_at)}::timestamptz,
        ${toIso(row.scheduled_start_at)}::timestamptz,
        ${toIso(row.scheduled_end_at)}::timestamptz,
        ${row.seo_title !== undefined && row.seo_title !== null ? String(row.seo_title) : null},
        ${row.seo_description !== undefined && row.seo_description !== null ? String(row.seo_description) : null},
        ${row.created_by !== undefined && row.created_by !== null ? String(row.created_by) : null},
        ${row.updated_by !== undefined && row.updated_by !== null ? String(row.updated_by) : null},
        ${toIso(row.createdAt)}::timestamptz,
        ${toIso(row.updatedAt)}::timestamptz,
        ${typeof row.__v === 'number' ? row.__v : 0},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

describePostgres(
  'PostgresCatalogProductsAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schemaName = `cat_prod_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schemaName}_broken`;
    let pg: TestPostgres;
    let pool: Pool;
    let adapter: PostgresCatalogProductsAdapter;
    let brokenAdapter: PostgresCatalogProductsAdapter;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
      await applyAllMigrations(pool, schemaName);
      await createBrokenView(pool, brokenSchema);
      adapter = new PostgresCatalogProductsAdapter(pool, schemaName);
      brokenAdapter = new PostgresCatalogProductsAdapter(pool, brokenSchema);
    }, 60_000);

    afterAll(async () => {
      if (pool) {
        await pool
          .query(
            `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE; DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE;`,
          )
          .catch(() => undefined);
        await pool.end();
      }
      if (pg) {
        await pg.stop();
      }
    });

    const resetTable = async () => {
      await pool.query(`TRUNCATE "${schemaName}".catalog_products`);
    };

    const readsHarness = (): CatalogProductsContractHarness => ({
      port: () => adapter,
      brokenPort: () => brokenAdapter,
      reset: resetTable,
      storeProducts: async (...rows) => seedProducts(pool, schemaName, rows),
    });

    const writesHarness = (): CatalogProductWritesContractHarness => ({
      port: () => adapter,
      brokenPort: () => brokenAdapter,
      allowsNegativePriceUpdate: false,
      reset: resetTable,
      storeProducts: async (...rows) => seedProducts(pool, schemaName, rows),
      storedProducts: async () => {
        const res = await pool.query<{ id: string }>(
          `SELECT id FROM "${schemaName}".catalog_products ORDER BY ctid ASC`,
        );
        const rows = await Promise.all(
          res.rows.map((r) => adapter.findById(new Types.ObjectId(r.id))),
        );
        return rows.filter(
          (r): r is NonNullable<typeof r> => r !== null,
        ) as unknown as Array<Record<string, unknown>>;
      },
      inTransaction: async <T>(
        outcome: 'commit' | 'abort',
        work: (session: ClientSession) => Promise<T>,
      ): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${schemaName}"`);
          await client.query('BEGIN');
          const result = await work(client as unknown as ClientSession);
          await client.query(outcome === 'commit' ? 'COMMIT' : 'ROLLBACK');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      },
    });

    describeCatalogProductsPortContract('postgres', readsHarness);
    describeCatalogProductWritesPortContract('postgres', writesHarness);
    describeCatalogProductSlugPortContract('postgres', writesHarness);

    describe('Postgres-specific constraints and inventory operations', () => {
      beforeEach(resetTable);

      it('enforces catalog_products_price_amount_min CHECK (price_amount >= 0) on updateAtVersion while skipping Mongoose-only validators like seo_title maxlength', async () => {
        const id = new Types.ObjectId('64640b900000000000000001');
        await seedProducts(pool, schemaName, [
          {
            _id: id,
            title: 'Tea',
            slug: 'tea',
            brand_id: new Types.ObjectId('64640b9b0000000000000001'),
            default_sku: 'TEA-1',
            price_amount: 100,
            currency: 'THB',
          },
        ]);

        await expect(
          adapter.updateAtVersion({ id, set: { price_amount: -1 } }),
        ).rejects.toThrow();

        const longSeo = 'x'.repeat(120);
        const updated = await adapter.updateAtVersion({
          id,
          set: { seo_title: longSeo },
        });
        expect(updated?.seo_title).toBe(longSeo);
      });

      it('reserves, commits, releases, and restores inventory for both variant SKUs and default SKUs', async () => {
        const id = new Types.ObjectId('64640b900000000000000002');
        await seedProducts(pool, schemaName, [
          {
            _id: id,
            title: 'Matcha',
            slug: 'matcha',
            brand_id: new Types.ObjectId('64640b9b0000000000000001'),
            default_sku: 'MAT-DEF',
            price_amount: 200,
            currency: 'THB',
            status: 'published',
            inventory_quantity: 5,
            reserved_quantity: 1,
            variants: [
              {
                sku: 'MAT-L',
                attributes: { size: 'L' },
                price_amount: 250,
                currency: 'THB',
                inventory_quantity: 4,
                reserved_quantity: 0,
                active: true,
              },
            ],
          },
        ]);

        await expect(
          adapter.reserveInventoryItem({
            product_id: id,
            variant_sku: 'MAT-L',
            quantity: 3,
          }),
        ).resolves.toBe(true);
        await expect(
          adapter.reserveInventoryItem({
            product_id: id,
            variant_sku: 'MAT-L',
            quantity: 2,
          }),
        ).resolves.toBe(false);

        await expect(
          adapter.reserveInventoryItem({
            product_id: id,
            variant_sku: 'MAT-DEF',
            quantity: 4,
          }),
        ).resolves.toBe(true);
        await expect(
          adapter.reserveInventoryItem({
            product_id: id,
            variant_sku: 'MAT-DEF',
            quantity: 1,
          }),
        ).resolves.toBe(false);

        await adapter.commitReservedInventoryItem({
          product_id: id,
          variant_sku: 'MAT-L',
          quantity: 3,
        });
        await adapter.releaseReservedInventoryItem({
          product_id: id,
          variant_sku: 'MAT-DEF',
          quantity: 2,
        });

        let row = await adapter.findById(id);
        expect(row?.variants?.[0]?.inventory_quantity).toBe(1);
        expect(row?.variants?.[0]?.reserved_quantity).toBe(0);
        expect(row?.inventory_quantity).toBe(5);
        expect(row?.reserved_quantity).toBe(3);

        await adapter.restoreCommittedInventoryItem({
          product_id: id,
          variant_sku: 'MAT-L',
          quantity: 3,
        });
        await adapter.restoreCommittedInventoryItem({
          product_id: id,
          variant_sku: 'MAT-DEF',
          quantity: 2,
        });

        row = await adapter.findById(id);
        expect(row?.variants?.[0]?.inventory_quantity).toBe(4);
        expect(row?.inventory_quantity).toBe(7);
      });
    });

    describeZones(`in TimeZone=${ZONE}`, () => {
      it('stores and reads product timestamps in UTC regardless of session TimeZone', async () => {
        const tzAdapter = new PostgresCatalogProductsAdapter(
          makeSchemaPool(pool, schemaName, ZONE),
          schemaName,
        );
        const pubAt = new Date('2099-06-15T12:00:00.000Z');
        const created = await tzAdapter.create(
          {
            title: 'NY Tea',
            slug: 'ny-tea',
            brand_id: new Types.ObjectId('64640b9b0000000000000001'),
            default_sku: 'NY-1',
            price_amount: 99,
            currency: 'USD',
            status: 'published',
            published_at: pubAt,
          },
          null,
        );
        const found = await tzAdapter.findById(created._id);
        expect(found?.published_at?.toISOString()).toBe(pubAt.toISOString());
        expect(found?.createdAt?.toISOString()).toBe(
          created.createdAt?.toISOString(),
        );
      });
    });
  },
);
