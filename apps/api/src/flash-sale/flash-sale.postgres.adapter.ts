import { FLASH_SALE_UPCOMING_LEAD_HOURS } from '@gogocash/contracts';
import { Types } from 'mongoose';

import {
  pgDirectExecutorOf,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { countryIsoInTokens } from 'src/utils/country';

import {
  type FlashSaleCampaignInsert,
  type FlashSaleCampaignReplace,
  FlashSalePort,
  type FlashSaleRow,
} from './flash-sale.port';

const UPCOMING_LEAD_MS = FLASH_SALE_UPCOMING_LEAD_HOURS * 3_600_000;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const CAMPAIGN_SELECT = pgRaw(
  `id, market, title, subtitle,
   to_char(starts_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS starts_at,
   to_char(ends_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ends_at,
   enabled, items, appearance,
   appearance IS NOT NULL AS appearance_stored,
   created_by, updated_by,
   to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at,
   version`,
);

const OVERLAP_SELECT = pgRaw(
  `id, title,
   to_char(starts_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS starts_at,
   to_char(ends_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ends_at`,
);

type CampaignSqlRow = {
  id: string;
  market: string | null;
  title: string;
  subtitle: string | null;
  starts_at: string | null;
  ends_at: string;
  enabled: boolean;
  items: unknown;
  appearance: unknown;
  appearance_stored: boolean;
  created_by: string;
  updated_by: string;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
};

type OverlapSqlRow = {
  id: string;
  title: string;
  starts_at: string | null;
  ends_at: string;
};

type AdminCouponSqlRow = {
  id: string;
  offer_id: string | null;
};

type PublicCouponSqlRow = {
  id: string;
  name: string | null;
  offer_id: string | null;
  discount: string | null;
  discount_type: string | null;
  discount_currency: string | null;
  start_date: string | null;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  quantity: string | null;
  quantity_used: number | null;
  unlimited_amount_enabled: boolean | null;
  disabled: boolean | null;
};

type AdminOfferSqlRow = {
  id: string;
  source: string | null;
  offer_id: string | null;
  merchant_id: string | null;
};

type PublicOfferSqlRow = {
  id: string;
  brand_id: string | null;
  source: string | null;
  offer_id: string | null;
  merchant_id: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  commission_store: string | null;
  product_type: unknown;
  logo: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  logo_circle: string | null;
  logo_asset: unknown;
  banner: string | null;
  banner_mobile: string | null;
  banner_asset: unknown;
};

type LinkedBrandSqlRow = {
  id: string;
  brand_name: string | null;
  logo: string | null;
  logo_asset: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  banner: string | null;
  banner_asset: unknown;
};

function normalizeId(id: string): string {
  if (!OBJECT_ID_HEX.test(id)) {
    throw new Error(
      `Cast to ObjectId failed for value "${id}" (type string) at path "_id"`,
    );
  }
  return id.toLowerCase();
}

function normalizeIds(ids: readonly string[]): string[] {
  return ids.map(normalizeId);
}

function normalizeItems(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    const ref = item as { kind: string; ref_id: string; position: number };
    return {
      kind: ref.kind,
      ref_id: normalizeId(String(ref.ref_id)),
      position: ref.position,
    };
  });
}

function parseNumeric(value: string | null): number | string | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
}

function toCampaignRow(row: CampaignSqlRow): FlashSaleRow {
  const out: FlashSaleRow = {
    _id: row.id,
  };
  if (row.market !== null) out.market = row.market;
  out.title = row.title;
  out.subtitle = row.subtitle;
  if (row.appearance_stored) out.appearance = row.appearance;
  if (row.starts_at !== null) out.starts_at = new Date(row.starts_at);
  out.ends_at = new Date(row.ends_at);
  out.enabled = row.enabled;
  if (row.items !== null) out.items = row.items;
  out.created_by = row.created_by;
  out.updated_by = row.updated_by;
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.version !== null) out.__v = row.version;
  return out;
}

function assignIfPresent(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  }
}

function toPublicCouponRow(row: PublicCouponSqlRow): FlashSaleRow {
  const out: FlashSaleRow = { _id: row.id };
  assignIfPresent(out, 'name', row.name);
  assignIfPresent(out, 'offer_id', row.offer_id);
  assignIfPresent(out, 'discount', parseNumeric(row.discount));
  assignIfPresent(out, 'discount_type', row.discount_type);
  assignIfPresent(out, 'discount_currency', row.discount_currency);
  assignIfPresent(out, 'start_date', row.start_date);
  assignIfPresent(out, 'end_date', row.end_date);
  assignIfPresent(out, 'start_time', row.start_time);
  assignIfPresent(out, 'end_time', row.end_time);
  assignIfPresent(out, 'quantity', parseNumeric(row.quantity));
  assignIfPresent(out, 'quantity_used', row.quantity_used);
  assignIfPresent(
    out,
    'unlimited_amount_enabled',
    row.unlimited_amount_enabled,
  );
  assignIfPresent(out, 'disabled', row.disabled);
  return out;
}

function toPublicOfferRow(row: PublicOfferSqlRow): FlashSaleRow {
  const out: FlashSaleRow = { _id: row.id };
  assignIfPresent(out, 'brand_id', row.brand_id);
  assignIfPresent(out, 'source', row.source);
  assignIfPresent(out, 'offer_id', parseNumeric(row.offer_id));
  assignIfPresent(out, 'merchant_id', parseNumeric(row.merchant_id));
  assignIfPresent(out, 'offer_name', row.offer_name);
  assignIfPresent(out, 'offer_name_display', row.offer_name_display);
  assignIfPresent(out, 'commission_store', parseNumeric(row.commission_store));
  assignIfPresent(out, 'product_type', row.product_type);
  assignIfPresent(out, 'logo', row.logo);
  assignIfPresent(out, 'logo_desktop', row.logo_desktop);
  assignIfPresent(out, 'logo_mobile', row.logo_mobile);
  assignIfPresent(out, 'logo_circle', row.logo_circle);
  assignIfPresent(out, 'logo_asset', row.logo_asset);
  assignIfPresent(out, 'banner', row.banner);
  assignIfPresent(out, 'banner_mobile', row.banner_mobile);
  assignIfPresent(out, 'banner_asset', row.banner_asset);
  return out;
}

function toLinkedBrandRow(row: LinkedBrandSqlRow): FlashSaleRow {
  const out: FlashSaleRow = { _id: row.id };
  assignIfPresent(out, 'brand_name', row.brand_name);
  assignIfPresent(out, 'logo', row.logo);
  assignIfPresent(out, 'logo_asset', row.logo_asset);
  assignIfPresent(out, 'logo_circle', row.logo_circle);
  assignIfPresent(out, 'logo_circle_asset', row.logo_circle_asset);
  assignIfPresent(out, 'banner', row.banner);
  assignIfPresent(out, 'banner_asset', row.banner_asset);
  return out;
}

function marketFilterClause(filter: Record<string, unknown>): PgSqlFragment {
  const market = filter.market;
  if (typeof market === 'string') {
    return pgSql`WHERE market = ${market}`;
  }
  if (
    market !== null &&
    typeof market === 'object' &&
    '$in' in market &&
    Array.isArray((market as { $in: unknown }).$in)
  ) {
    const markets = (market as { $in: unknown[] }).$in.map(String);
    return pgSql`WHERE market = ANY(${markets}::text[])`;
  }
  return pgSql``;
}

/**
 * `FlashSalePort` on PostgreSQL via direct `pg` (`pg-sql.ts`), matching
 * `MongoFlashSaleAdapter` across `flash_sale_campaigns` (`0041_flash_sale.sql`),
 * `flash_sale_market_locks` (`0041_flash_sale.sql`), `coupons` (`0028_coupons.sql`),
 * `offers` (`0033_offers.sql`), and `brands` (`0032_brands.sql`).
 */
export class PostgresFlashSaleAdapter extends FlashSalePort {
  private readonly db: PgQueryExecutor;
  private readonly campaignsTable: PgRawSql;
  private readonly locksTable: PgRawSql;
  private readonly couponsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.campaignsTable = pgTable('flash_sale_campaigns', schema);
    this.locksTable = pgTable('flash_sale_market_locks', schema);
    this.couponsTable = pgTable('coupons', schema);
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
  }

  async listCampaigns(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<FlashSaleRow[]> {
    const whereClause = marketFilterClause(filter);
    const limitClause =
      Number.isFinite(limit) && limit > 0 ? pgSql`LIMIT ${limit}` : pgSql``;
    const rows = await this.db.query<CampaignSqlRow>(pgSql`
      SELECT ${CAMPAIGN_SELECT}
      FROM ${this.campaignsTable}
      ${whereClause}
      ORDER BY starts_at DESC NULLS LAST, id DESC
      ${limitClause}
    `);
    return rows.map(toCampaignRow);
  }

  async findCampaignById(
    id: string,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const key = normalizeId(id);
    const row = await pgDirectExecutorOf(tx).queryOne<CampaignSqlRow>(pgSql`
      SELECT ${CAMPAIGN_SELECT}
      FROM ${this.campaignsTable}
      WHERE id = ${key}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async insertCampaign(
    doc: FlashSaleCampaignInsert,
    tx: TransactionToken,
  ): Promise<FlashSaleRow> {
    const at = new Date().toISOString();
    const id = new Types.ObjectId().toHexString();
    const items = normalizeItems(doc.items);
    const appearanceValue =
      doc.appearance !== undefined
        ? pgSql`${JSON.stringify(doc.appearance)}::jsonb`
        : pgSql`${null}`;
    const row = await pgDirectExecutorOf(tx).queryOne<CampaignSqlRow>(pgSql`
      INSERT INTO ${this.campaignsTable} (
        id, market, title, subtitle, starts_at, ends_at, enabled,
        items, appearance, created_by, updated_by, created_at, updated_at, version
      ) VALUES (
        ${id},
        ${doc.market},
        ${doc.title},
        ${doc.subtitle},
        ${doc.starts_at.toISOString()}::timestamptz,
        ${doc.ends_at.toISOString()}::timestamptz,
        ${doc.enabled},
        ${JSON.stringify(items)}::jsonb,
        ${appearanceValue},
        ${doc.created_by},
        ${doc.updated_by},
        ${at}::timestamptz,
        ${at}::timestamptz,
        0
      )
      RETURNING ${CAMPAIGN_SELECT}
    `);
    if (!row) throw new Error('flash sale insert returned no row');
    return toCampaignRow(row);
  }

  async replaceCampaign(
    id: string,
    market: string,
    set: FlashSaleCampaignReplace,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const key = normalizeId(id);
    const at = new Date().toISOString();
    const sets: PgSqlFragment[] = [pgSql`updated_at = ${at}::timestamptz`];

    if ('market' in set && set.market !== undefined) {
      sets.push(pgSql`market = ${set.market}`);
    }
    if ('title' in set && set.title !== undefined) {
      sets.push(pgSql`title = ${set.title}`);
    }
    if ('subtitle' in set && set.subtitle !== undefined) {
      sets.push(pgSql`subtitle = ${set.subtitle}`);
    }
    if ('appearance' in set && set.appearance !== undefined) {
      sets.push(pgSql`appearance = ${JSON.stringify(set.appearance)}::jsonb`);
    }
    if ('starts_at' in set && set.starts_at !== undefined) {
      const startsAt =
        set.starts_at instanceof Date
          ? set.starts_at.toISOString()
          : set.starts_at;
      sets.push(pgSql`starts_at = ${startsAt}::timestamptz`);
    }
    if ('ends_at' in set && set.ends_at !== undefined) {
      const endsAt =
        set.ends_at instanceof Date ? set.ends_at.toISOString() : set.ends_at;
      sets.push(pgSql`ends_at = ${endsAt}::timestamptz`);
    }
    if ('enabled' in set && set.enabled !== undefined) {
      sets.push(pgSql`enabled = ${set.enabled}`);
    }
    if ('items' in set && set.items !== undefined) {
      sets.push(
        pgSql`items = ${JSON.stringify(normalizeItems(set.items))}::jsonb`,
      );
    }
    if ('updated_by' in set && set.updated_by !== undefined) {
      sets.push(pgSql`updated_by = ${set.updated_by}`);
    }

    const row = await pgDirectExecutorOf(tx).queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.campaignsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${key} AND market = ${market}
      RETURNING ${CAMPAIGN_SELECT}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async deleteCampaign(
    id: string,
    market: string,
    tx: TransactionToken,
  ): Promise<number> {
    const key = normalizeId(id);
    return pgDirectExecutorOf(tx).execute(pgSql`
      DELETE FROM ${this.campaignsTable}
      WHERE id = ${key} AND market = ${market}
    `);
  }

  async findEnabledOverlap(
    market: string,
    startsAt: Date,
    endsAt: Date,
    excludeId: string | undefined,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const excludeClause = excludeId
      ? pgSql`AND id <> ${normalizeId(excludeId)}`
      : pgSql``;
    const row = await pgDirectExecutorOf(tx).queryOne<OverlapSqlRow>(pgSql`
      SELECT ${OVERLAP_SELECT}
      FROM ${this.campaignsTable}
      WHERE market = ${market}
        AND enabled IS TRUE
        AND starts_at < ${endsAt.toISOString()}::timestamptz
        AND ends_at > ${startsAt.toISOString()}::timestamptz
        ${excludeClause}
      ORDER BY starts_at ASC, ends_at ASC, seq ASC
      LIMIT 1
    `);
    if (!row) return null;
    const out: FlashSaleRow = {
      _id: row.id,
      title: row.title,
      ends_at: new Date(row.ends_at),
    };
    if (row.starts_at !== null) out.starts_at = new Date(row.starts_at);
    return out;
  }

  async provisionMarketLock(market: string): Promise<void> {
    await this.db.execute(pgSql`
      INSERT INTO ${this.locksTable} (id, rev)
      VALUES (${market}, 0)
      ON CONFLICT (id) DO NOTHING
    `);
  }

  async bumpMarketLock(market: string, tx: TransactionToken): Promise<void> {
    await pgDirectExecutorOf(tx).execute(pgSql`
      INSERT INTO ${this.locksTable} (id, rev)
      VALUES (${market}, 1)
      ON CONFLICT (id) DO UPDATE SET rev = ${this.locksTable}.rev + 1
    `);
  }

  async findAdminCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    if (ids.length === 0) return [];
    const lowerIds = normalizeIds(ids);
    const rows = await this.db.query<AdminCouponSqlRow>(pgSql`
      SELECT id, offer_id
      FROM ${this.couponsTable}
      WHERE id = ANY(${lowerIds}::text[])
        AND archived_at_present IS FALSE
    `);
    return rows.map((row) => {
      const out: FlashSaleRow = { _id: row.id };
      if (row.offer_id !== null) out.offer_id = row.offer_id;
      return out;
    });
  }

  async findAdminOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    if (ids.length === 0) return [];
    const tokens = countryIsoInTokens(market);
    if (!tokens) return [];
    const lowerIds = normalizeIds(ids);
    const rows = await this.db.query<AdminOfferSqlRow>(pgSql`
      SELECT id, source, offer_id, merchant_id
      FROM ${this.offersTable}
      WHERE id = ANY(${lowerIds}::text[])
        AND (
          is_global IS TRUE
          OR (jsonb_typeof(countries_iso) = 'array' AND countries_iso ?| ${tokens}::text[])
        )
    `);
    return rows.map((row) => {
      const out: FlashSaleRow = { _id: row.id };
      assignIfPresent(out, 'source', row.source);
      assignIfPresent(out, 'offer_id', parseNumeric(row.offer_id));
      assignIfPresent(out, 'merchant_id', parseNumeric(row.merchant_id));
      return out;
    });
  }

  async findCurrentCampaign(
    market: string,
    now: Date,
  ): Promise<FlashSaleRow | null> {
    const opening = new Date(now.getTime() + UPCOMING_LEAD_MS);
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      SELECT ${CAMPAIGN_SELECT}
      FROM ${this.campaignsTable}
      WHERE market = ${market}
        AND enabled IS TRUE
        AND ends_at > ${now.toISOString()}::timestamptz
        AND starts_at <= ${opening.toISOString()}::timestamptz
      ORDER BY starts_at ASC, id ASC
      LIMIT 1
    `);
    return row ? toCampaignRow(row) : null;
  }

  async findPublicCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    if (ids.length === 0) return [];
    const lowerIds = normalizeIds(ids);
    const rows = await this.db.query<PublicCouponSqlRow>(pgSql`
      SELECT id, name, offer_id, discount, discount_type, discount_currency,
             start_date, end_date, start_time, end_time,
             quantity, quantity_used, unlimited_amount_enabled, disabled
      FROM ${this.couponsTable}
      WHERE id = ANY(${lowerIds}::text[])
        AND archived_at_present IS FALSE
    `);
    return rows.map(toPublicCouponRow);
  }

  async findPublicOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    if (ids.length === 0) return [];
    const tokens = countryIsoInTokens(market);
    if (!tokens) return [];
    const lowerIds = normalizeIds(ids);
    const rows = await this.db.query<PublicOfferSqlRow>(pgSql`
      SELECT id, brand_id, source, offer_id, merchant_id,
             offer_name, offer_name_display, commission_store, product_type,
             logo, logo_desktop, logo_mobile, logo_circle, logo_asset,
             banner, banner_mobile, banner_asset
      FROM ${this.offersTable}
      WHERE id = ANY(${lowerIds}::text[])
        AND disabled IS NOT TRUE
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
        AND partner_availability IS DISTINCT FROM 'unavailable'
        AND cashback_allowed IS NOT FALSE
        AND source IS DISTINCT FROM 'manual'
        AND offer_id IS NOT NULL AND offer_id > 0
        AND merchant_id IS NOT NULL AND merchant_id > 0
        AND (
          is_global IS TRUE
          OR (jsonb_typeof(countries_iso) = 'array' AND countries_iso ?| ${tokens}::text[])
        )
    `);
    return rows.map(toPublicOfferRow);
  }

  async findLinkedBrands(ids: readonly string[]): Promise<FlashSaleRow[]> {
    if (ids.length === 0) return [];
    const lowerIds = normalizeIds(ids);
    const rows = await this.db.query<LinkedBrandSqlRow>(pgSql`
      SELECT id, brand_name, logo, logo_asset, logo_circle, logo_circle_asset,
             banner, banner_asset
      FROM ${this.brandsTable}
      WHERE id = ANY(${lowerIds}::text[])
        AND disabled IS NOT TRUE
    `);
    return rows.map(toLinkedBrandRow);
  }
}
