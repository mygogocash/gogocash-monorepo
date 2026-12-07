import { dedupeStrings, utcColSql as utcCol } from 'src/common/pg-row-decoders';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { INVOLVE_CAMPAIGN_SOURCE } from 'src/involve-xtra/schemas/involve-campaign.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { countryIsoInTokens } from 'src/utils/country';

import {
  HOME_FEED_COUPON_QUERY_LIMIT,
  HOME_FEED_DEAL_QUERY_LIMIT,
  HOME_FEED_OFFER_QUERY_LIMIT,
  type HomeFeedPlainRow,
  HomeFeedPort,
} from './home-feed.port';

const OFFER_COLUMNS = pgRaw(
  `id, brand_id, offer_id, merchant_id, offer_name, offer_name_display,
   source, status, disabled, partner_availability, cashback_allowed,
   is_global, countries_iso, commission_store, product_type,
   logo, logo_desktop, logo_mobile, logo_circle, logo_asset,
   banner, banner_mobile, banner_asset`,
);

const BRAND_COLUMNS = pgRaw(
  `id, brand_name, logo, logo_asset, logo_circle, logo_circle_asset,
   banner, banner_asset`,
);

const COUPON_COLUMNS = pgRaw(
  `id, name, offer_id, code, code_enabled, start_date, end_date,
   start_time, end_time, min_spend, min_spend_currency, discount,
   discount_type, discount_currency, quantity, quantity_used,
   unlimited_amount_enabled, disabled`,
);

const DEAL_COLUMNS = pgRaw(
  `id, source, country, active, offer_id, offer_id_kind, campaign_name,
   voucher_code, banner_image_url, ${utcCol('date_start')}, date_start_kind,
   ${utcCol('date_end')}, date_end_kind`,
);

type RawOfferRow = {
  id: string;
  brand_id: string | null;
  offer_id: string | number | null;
  merchant_id: string | number | null;
  offer_name: string | null;
  offer_name_display: string | null;
  source: string | null;
  status: string | null;
  disabled: boolean | null;
  partner_availability: string | null;
  cashback_allowed: boolean | null;
  is_global: boolean | null;
  countries_iso: unknown;
  commission_store: string | number | null;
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

type RawBrandRow = {
  id: string;
  brand_name: string | null;
  logo: string | null;
  logo_asset: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  banner: string | null;
  banner_asset: unknown;
};

type RawCouponRow = {
  id: string;
  name: string | null;
  offer_id: string | null;
  code: string | null;
  code_enabled: boolean | null;
  start_date: string | null;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  min_spend: string | null;
  min_spend_currency: string | null;
  discount: string | number | null;
  discount_type: string | null;
  discount_currency: string | null;
  quantity: string | number | null;
  quantity_used: number | null;
  unlimited_amount_enabled: boolean | null;
  disabled: boolean | null;
};

type RawDealRow = {
  id: string;
  source: string | null;
  country: string | null;
  active: boolean | null;
  offer_id: string | null;
  offer_id_kind: string | null;
  campaign_name: string | null;
  voucher_code: string | null;
  banner_image_url: string | null;
  date_start: string | null;
  date_start_kind: string | null;
  date_end: string | null;
  date_end_kind: string | null;
};

function toNumberOrSkip(
  row: HomeFeedPlainRow,
  key: string,
  value: string | number | null,
): void {
  if (value === null || value === undefined) return;
  row[key] = typeof value === 'number' ? value : Number(value);
}

function setNonNull(
  row: HomeFeedPlainRow,
  entries: ReadonlyArray<readonly [string, unknown]>,
): void {
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined) {
      row[key] = value;
    }
  }
}

function toOfferRow(raw: RawOfferRow): HomeFeedPlainRow {
  const row: HomeFeedPlainRow = { _id: raw.id };
  setNonNull(row, [
    ['brand_id', raw.brand_id],
    ['offer_name', raw.offer_name],
    ['offer_name_display', raw.offer_name_display],
    ['source', raw.source],
    ['status', raw.status],
    ['disabled', raw.disabled],
    ['partner_availability', raw.partner_availability],
    ['cashback_allowed', raw.cashback_allowed],
    ['is_global', raw.is_global],
    ['countries_iso', raw.countries_iso],
    ['product_type', raw.product_type],
    ['logo', raw.logo],
    ['logo_desktop', raw.logo_desktop],
    ['logo_mobile', raw.logo_mobile],
    ['logo_circle', raw.logo_circle],
    ['logo_asset', raw.logo_asset],
    ['banner', raw.banner],
    ['banner_mobile', raw.banner_mobile],
    ['banner_asset', raw.banner_asset],
  ]);
  toNumberOrSkip(row, 'offer_id', raw.offer_id);
  toNumberOrSkip(row, 'merchant_id', raw.merchant_id);
  toNumberOrSkip(row, 'commission_store', raw.commission_store);
  return row;
}

function toBrandRow(raw: RawBrandRow): HomeFeedPlainRow {
  const row: HomeFeedPlainRow = { _id: raw.id };
  setNonNull(row, [
    ['brand_name', raw.brand_name],
    ['logo', raw.logo],
    ['logo_asset', raw.logo_asset],
    ['logo_circle', raw.logo_circle],
    ['logo_circle_asset', raw.logo_circle_asset],
    ['banner', raw.banner],
    ['banner_asset', raw.banner_asset],
  ]);
  return row;
}

function toCouponRow(raw: RawCouponRow): HomeFeedPlainRow {
  const row: HomeFeedPlainRow = { _id: raw.id };
  setNonNull(row, [
    ['name', raw.name],
    ['offer_id', raw.offer_id],
    ['code', raw.code],
    ['code_enabled', raw.code_enabled],
    ['start_date', raw.start_date],
    ['end_date', raw.end_date],
    ['start_time', raw.start_time],
    ['end_time', raw.end_time],
    ['min_spend', raw.min_spend],
    ['min_spend_currency', raw.min_spend_currency],
    ['discount_type', raw.discount_type],
    ['discount_currency', raw.discount_currency],
    ['quantity_used', raw.quantity_used],
    ['unlimited_amount_enabled', raw.unlimited_amount_enabled],
    ['disabled', raw.disabled],
  ]);
  toNumberOrSkip(row, 'discount', raw.discount);
  toNumberOrSkip(row, 'quantity', raw.quantity);
  return row;
}

function toDealRow(raw: RawDealRow): HomeFeedPlainRow {
  const row: HomeFeedPlainRow = { _id: raw.id };
  setNonNull(row, [
    ['source', raw.source],
    ['country', raw.country],
    ['active', raw.active],
    ['campaignName', raw.campaign_name],
    ['voucherCode', raw.voucher_code],
    ['bannerImageUrl', raw.banner_image_url],
  ]);

  if (raw.offer_id_kind === 'null') row.offerId = null;
  else if (raw.offer_id_kind === 'objectid' && raw.offer_id !== null) {
    row.offerId = raw.offer_id;
  }

  if (raw.date_start_kind === 'null') row.dateStart = null;
  else if (raw.date_start_kind === 'instant' && raw.date_start !== null) {
    row.dateStart = new Date(raw.date_start);
  }

  if (raw.date_end_kind === 'null') row.dateEnd = null;
  else if (raw.date_end_kind === 'instant' && raw.date_end !== null) {
    row.dateEnd = new Date(raw.date_end);
  }

  return row;
}

/**
 * `HomeFeedPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `offers` (`0033`), `brands` (`0032`), `coupons` (`0028`), and
 * `involve_campaigns` (`0025`). Every read is parameterized and store failures
 * throw.
 */
export class PostgresHomeFeedAdapter extends HomeFeedPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;
  private readonly couponsTable: PgRawSql;
  private readonly campaignsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
    this.couponsTable = pgTable('coupons', schema);
    this.campaignsTable = pgTable('involve_campaigns', schema);
  }

  async findParentOffers(market: string): Promise<HomeFeedPlainRow[]> {
    const tokens = countryIsoInTokens(market);
    const countryClause = tokens
      ? pgSql` AND (is_global IS TRUE OR (
          countries_iso IS NOT NULL
          AND jsonb_typeof(countries_iso) = 'array'
          AND jsonb_exists_any(countries_iso, ${tokens}::text[])
        ))`
      : pgSql``;

    const rows = await this.db.query<RawOfferRow>(
      pgSql`SELECT ${OFFER_COLUMNS}
            FROM ${this.offersTable}
            WHERE disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND cashback_allowed IS NOT FALSE
              AND source IS DISTINCT FROM 'manual'
              AND offer_id IS NOT NULL AND offer_id > 0
              AND merchant_id IS NOT NULL AND merchant_id > 0
              ${countryClause}
            ORDER BY id ASC
            LIMIT ${HOME_FEED_OFFER_QUERY_LIMIT}`,
    );
    return rows.map(toOfferRow);
  }

  async findBrandsByIds(ids: readonly string[]): Promise<HomeFeedPlainRow[]> {
    const uniqueIds = dedupeStrings(ids);
    if (uniqueIds.length === 0) return [];
    const rows = await this.db.query<RawBrandRow>(
      pgSql`SELECT ${BRAND_COLUMNS}
            FROM ${this.brandsTable}
            WHERE id = ANY(${uniqueIds}::text[])
              AND disabled IS NOT TRUE`,
    );
    return rows.map(toBrandRow);
  }

  async findCouponsForParents(
    parentIds: readonly string[],
    now: Date,
  ): Promise<HomeFeedPlainRow[]> {
    const uniqueParentIds = dedupeStrings(parentIds);
    if (uniqueParentIds.length === 0) return [];
    const minEndDate = bangkokDayKey(now);
    const rows = await this.db.query<RawCouponRow>(
      pgSql`SELECT ${COUPON_COLUMNS}
            FROM ${this.couponsTable}
            WHERE archived_at_present = false
              AND disabled IS NOT TRUE
              AND offer_id_present = true
              AND offer_id = ANY(${uniqueParentIds}::text[])
              AND end_date IS NOT NULL
              AND end_date >= ${minEndDate}
            ORDER BY end_date ASC, id ASC
            LIMIT ${HOME_FEED_COUPON_QUERY_LIMIT}`,
    );
    return rows.map(toCouponRow);
  }

  async findDealsForParents(
    parentIds: readonly string[],
    xtraCountry: string,
    now: Date,
    horizon: Date,
  ): Promise<HomeFeedPlainRow[]> {
    const uniqueParentIds = dedupeStrings(parentIds);
    if (uniqueParentIds.length === 0) return [];
    const rows = await this.db.query<RawDealRow>(
      pgSql`SELECT ${DEAL_COLUMNS}
            FROM ${this.campaignsTable}
            WHERE source = ${INVOLVE_CAMPAIGN_SOURCE}
              AND country = ${xtraCountry}
              AND active IS TRUE
              AND offer_id_kind = 'objectid'
              AND offer_id = ANY(${uniqueParentIds}::text[])
              AND (date_end IS NULL OR date_end >= ${horizon.toISOString()}::timestamptz)
              AND (date_start IS NULL OR date_start <= ${now.toISOString()}::timestamptz)
            ORDER BY date_end ASC NULLS FIRST, id ASC
            LIMIT ${HOME_FEED_DEAL_QUERY_LIMIT}`,
    );
    return rows.map(toDealRow);
  }
}
