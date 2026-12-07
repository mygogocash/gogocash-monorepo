import { randomBytes } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  TopBrandMembershipPort,
  type TopBrandWrittenLists,
} from './top-brand-membership.port';
import type { TopBrandConfigLike } from './top-brand.contract';

const HEX_OBJECT_ID = /^[0-9a-f]{24}$/i;

type TopBrandConfigSqlRow = {
  brands: unknown;
  brands_desktop: unknown;
  brands_mobile: unknown;
};

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function validObjectIds(offerIds: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of offerIds) {
    if (HEX_OBJECT_ID.test(raw)) {
      seen.add(raw.toLowerCase());
    }
  }
  return [...seen];
}

/**
 * Direct-`pg` PostgreSQL adapter for `TopBrandMembershipPort`
 * (`0043_admin_adapter_order_and_missing_tables.sql` `top_brand_configs` +
 * `0033_offers.sql` `offers`).
 */
export class PostgresTopBrandMembershipAdapter extends TopBrandMembershipPort {
  private readonly db: PgQueryExecutor;
  private readonly configsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.configsTable = pgTable('top_brand_configs', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async findLists(): Promise<TopBrandConfigLike | null> {
    const rows = await this.db.query<TopBrandConfigSqlRow>(pgSql`
      SELECT brands, brands_desktop, brands_mobile
      FROM ${this.configsTable}
      ORDER BY seq ASC
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;

    const out: TopBrandConfigLike = {};
    if (Array.isArray(row.brands)) {
      out.brands = row.brands as TopBrandConfigLike['brands'];
    }
    if (Array.isArray(row.brands_desktop)) {
      out.brandsDesktop =
        row.brands_desktop as TopBrandConfigLike['brandsDesktop'];
    }
    if (Array.isArray(row.brands_mobile)) {
      out.brandsMobile =
        row.brands_mobile as TopBrandConfigLike['brandsMobile'];
    }
    return out;
  }

  async removeOffer(offerId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.configsTable}
      SET brands = CASE
            WHEN brands IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands) WITH ORDINALITY AS arr(elem, ord)
                WHERE elem->>'offerId' IS DISTINCT FROM ${offerId}
              ),
              '[]'::jsonb
            )
          END,
          brands_desktop = CASE
            WHEN brands_desktop IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands_desktop) WITH ORDINALITY AS arr(elem, ord)
                WHERE elem->>'offerId' IS DISTINCT FROM ${offerId}
              ),
              '[]'::jsonb
            )
          END,
          brands_mobile = CASE
            WHEN brands_mobile IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands_mobile) WITH ORDINALITY AS arr(elem, ord)
                WHERE elem->>'offerId' IS DISTINCT FROM ${offerId}
              ),
              '[]'::jsonb
            )
          END,
          updated_at = ${nowIso}::timestamptz
      WHERE id = (
        SELECT id
        FROM ${this.configsTable}
        ORDER BY seq ASC
        LIMIT 1
      )
    `);
  }

  async replaceLists(lists: TopBrandWrittenLists): Promise<void> {
    const nowIso = new Date().toISOString();
    const newId = newObjectIdHex();
    const brandsJson = JSON.stringify(lists.brands);
    const brandsDesktopJson = JSON.stringify(lists.brandsDesktop);
    const brandsMobileJson = JSON.stringify(lists.brandsMobile);

    await this.db.execute(pgSql`
      WITH target AS (
        SELECT id
        FROM ${this.configsTable}
        ORDER BY seq ASC
        LIMIT 1
      ),
      updated AS (
        UPDATE ${this.configsTable} t
        SET brands = ${brandsJson}::jsonb,
            brands_desktop = ${brandsDesktopJson}::jsonb,
            brands_mobile = ${brandsMobileJson}::jsonb,
            updated_at = ${nowIso}::timestamptz
        FROM target
        WHERE t.id = target.id
        RETURNING t.id
      )
      INSERT INTO ${this.configsTable} (
        id,
        market,
        market_is_null,
        brands,
        brands_desktop,
        brands_mobile,
        version,
        created_at,
        updated_at
      )
      SELECT
        ${newId},
        'TH',
        false,
        ${brandsJson}::jsonb,
        ${brandsDesktopJson}::jsonb,
        ${brandsMobileJson}::jsonb,
        0,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      WHERE NOT EXISTS (SELECT 1 FROM updated)
    `);
  }

  async setExtraStoreMembers(offerIds: readonly string[]): Promise<void> {
    const nowIso = new Date().toISOString();
    const ids = validObjectIds(offerIds);
    if (ids.length > 0) {
      await this.db.execute(pgSql`
        UPDATE ${this.offersTable}
        SET extra_store = true,
            updated_at = ${nowIso}::timestamptz
        WHERE id = ANY(${ids}::text[])
      `);
      await this.db.execute(pgSql`
        UPDATE ${this.offersTable}
        SET extra_store = false,
            updated_at = ${nowIso}::timestamptz
        WHERE extra_store IS TRUE
          AND NOT (id = ANY(${ids}::text[]))
      `);
      return;
    }

    await this.db.execute(pgSql`
      UPDATE ${this.offersTable}
      SET extra_store = false,
          updated_at = ${nowIso}::timestamptz
      WHERE extra_store IS TRUE
    `);
  }
}
