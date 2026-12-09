import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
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

import { describeShopLinksMemberPortContract } from './shop-links-member.port.contract';
import { PostgresShopLinksMemberAdapter } from './shop-links-member.postgres.adapter';

/**
 * `ShopLinksMemberPort` on PostgreSQL 19 (`offers` + `shop_links` from `0033`,
 * `0043`, `0053`, `0055`, `0056`), running the shared contract plus broken-view
 * failure checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[shop-links-member postgres spec] skipped: ${skipReason}`);
}

describePostgres('PostgresShopLinksMemberAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let db: PgQueryExecutor;
  let schema: string;
  let brokenOfferSchema: string;
  let brokenShopSchema: string;
  let adapter: PostgresShopLinksMemberAdapter;
  let brokenOfferAdapter: PostgresShopLinksMemberAdapter;
  let brokenShopAdapter: PostgresShopLinksMemberAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    db = toPgExecutor(pool);
    schema = await server.createSchema('shoplinksmember');
    brokenOfferSchema = await server.createSchema('shoplinksbrokenoffer');
    brokenShopSchema = await server.createSchema('shoplinksbrokenshop');
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, brokenOfferSchema);
    await applyAllMigrations(pool, brokenShopSchema);

    await pool.query(`
      DROP TABLE IF EXISTS "${brokenOfferSchema}".offers CASCADE;
      CREATE VIEW "${brokenOfferSchema}".offers AS
      SELECT
        ''::text AS id,
        ''::text AS source,
        ''::text AS source_kind,
        0::bigint AS offer_id,
        0::bigint AS merchant_id,
        ''::text AS offer_name,
        ''::text AS offer_name_display,
        ''::text AS countries,
        'null'::jsonb AS countries_iso,
        false::boolean AS is_global,
        '{}'::text[] AS merchant_domains,
        false::boolean AS disabled,
        ''::text AS status,
        ''::text AS partner_availability,
        true::boolean AS cashback_allowed,
        '{}'::text[] AS stored_null_keys,
        0::bigint AS seq
      FROM (VALUES (1)) AS _v(n)
      WHERE (_v.n / (_v.n - 1)) = 1;
    `);

    await pool.query(`
      DROP TABLE IF EXISTS "${brokenShopSchema}".shop_links CASCADE;
      CREATE VIEW "${brokenShopSchema}".shop_links AS
      SELECT
        ''::text AS id,
        ''::text AS shop_name,
        ''::text AS marketplace,
        ''::text AS country,
        ''::text AS shop_url,
        ''::text AS logo_url,
        ''::text AS offer_id,
        ''::text AS offer_id_kind,
        true::boolean AS enabled,
        '{}'::jsonb AS extra
      FROM (VALUES (1)) AS _v(n)
      WHERE (_v.n / (_v.n - 1)) = 1;
    `);

    adapter = new PostgresShopLinksMemberAdapter(pool, { schema });
    brokenOfferAdapter = new PostgresShopLinksMemberAdapter(pool, {
      schema: brokenOfferSchema,
    });
    brokenShopAdapter = new PostgresShopLinksMemberAdapter(pool, {
      schema: brokenShopSchema,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  async function resetTables(): Promise<void> {
    const offers = pgTable('offers', schema);
    const shopLinks = pgTable('shop_links', schema);
    await db.execute(pgSql`TRUNCATE ${shopLinks}, ${offers}`);
  }

  describeShopLinksMemberPortContract('PostgreSQL', () => ({
    port: () => adapter,
    brokenOfferPort: () => brokenOfferAdapter,
    brokenShopPort: () => brokenShopAdapter,
    reset: resetTables,
    async insertProgramme(doc: Record<string, unknown>) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id
          : new Types.ObjectId(
              typeof doc._id === 'string' ? doc._id : undefined,
            );
      const idHex = id.toHexString();
      const offers = pgTable('offers', schema);
      const hasSource = Object.prototype.hasOwnProperty.call(doc, 'source');
      const source = hasSource ? (doc.source as string | null) : null;
      const sourceKind = !hasSource
        ? 'absent'
        : doc.source === null
          ? 'null'
          : 'string';

      await db.execute(pgSql`
        INSERT INTO ${offers} (
          id,
          source,
          source_kind,
          offer_id,
          merchant_id,
          offer_name,
          offer_name_display,
          countries,
          countries_iso,
          is_global,
          merchant_domains,
          disabled,
          status,
          partner_availability,
          cashback_allowed
        )
        VALUES (
          ${idHex},
          ${source},
          ${sourceKind},
          ${doc.offer_id === undefined || doc.offer_id === null ? null : String(doc.offer_id)}::bigint,
          ${doc.merchant_id === undefined || doc.merchant_id === null ? null : String(doc.merchant_id)}::bigint,
          ${(doc.offer_name as string | null | undefined) ?? null},
          ${(doc.offer_name_display as string | null | undefined) ?? null},
          ${(doc.countries as string | null | undefined) ?? null},
          ${doc.countries_iso !== undefined ? JSON.stringify(doc.countries_iso) : null}::jsonb,
          ${typeof doc.is_global === 'boolean' ? doc.is_global : null},
          ${Array.isArray(doc.merchant_domains) ? (doc.merchant_domains as string[]) : null}::text[],
          ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
          ${(doc.status as string | null | undefined) ?? null},
          ${(doc.partner_availability as string | null | undefined) ?? null},
          ${typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null}
        )
      `);

      return id;
    },
    async insertShop(doc: Record<string, unknown>) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      const shopLinks = pgTable('shop_links', schema);
      let offerId: string | null = null;
      let offerIdKind: string | null = null;
      if (doc.offer_id instanceof Types.ObjectId) {
        offerId = doc.offer_id.toHexString();
        offerIdKind = 'objectid';
      } else if (typeof doc.offer_id === 'string') {
        offerId = doc.offer_id;
        offerIdKind = 'string';
      }
      const hasLogoNull =
        Object.prototype.hasOwnProperty.call(doc, 'logo_url') &&
        doc.logo_url === null;

      await db.execute(pgSql`
        INSERT INTO ${shopLinks} (
          id,
          shop_name,
          marketplace,
          country,
          shop_url,
          logo_url,
          offer_id,
          offer_id_kind,
          enabled,
          extra
        )
        VALUES (
          ${id},
          ${(doc.shop_name as string | null | undefined) ?? null},
          ${(doc.marketplace as string | null | undefined) ?? null},
          ${(doc.country as string | null | undefined) ?? null},
          ${(doc.shop_url as string | null | undefined) ?? null},
          ${(doc.logo_url as string | null | undefined) ?? null},
          ${offerId},
          ${offerIdKind},
          ${typeof doc.enabled === 'boolean' ? doc.enabled : null},
          ${hasLogoNull ? JSON.stringify({ __logo_url_null: true }) : null}::jsonb
        )
      `);
    },
  }));
});
