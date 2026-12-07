import { Types } from 'mongoose';

import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CARD_BRAND_FIELDS,
  OfferPublicCmsReadPort,
  TOP_BRAND_CARD_FIELDS,
  type CuratedEntryRow,
  type CuratedListRow,
  type LandingRailRow,
  type PublicCmsRow,
} from './offer-public-cms-read.port';
import type { SpecificPageBannerTarget } from './specific-page-banner.contract';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function asObjectIdHex(value: string): string {
  return new Types.ObjectId(value).toHexString();
}

const BANNER_COLUMNS = pgRaw(
  `id, start_date, end_date,
   link_1, link_2, link_3, link_4, link_5,
   link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
   image_1, image_2, image_3, image_4, image_5,
   enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
   start_date_1, start_date_2, start_date_3, start_date_4, start_date_5,
   end_date_1, end_date_2, end_date_3, end_date_4, end_date_5,
   market, market_kind, null_fields, extra, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const PAGE_BANNER_COLUMNS = pgRaw(
  `id, target, start_date, end_date,
   link_1, link_2, link_3, link_4, link_5,
   link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
   image_1, image_2, image_3, image_4, image_5,
   enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
   start_date_1, start_date_2, start_date_3, start_date_4, start_date_5,
   end_date_1, end_date_2, end_date_3, end_date_4, end_date_5,
   market, market_kind, null_fields, extra, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const CARD_OFFER_COLUMNS = pgRaw(
  `id, brand_id, brand_id_kind, brand_id_raw,
   offer_id, offer_id_kind, offer_id_raw,
   offer_name, offer_name_display,
   logo, logo_desktop, logo_mobile, logo_circle,
   banner, banner_mobile,
   commission_store, commission_store_kind, commission_store_raw,
   product_type, stored_null_keys`,
);

const CARD_BRAND_COLUMNS = pgRaw(
  `id, brand_name, logo, logo_raw, logo_asset, logo_asset_raw,
   logo_circle, logo_circle_asset, logo_circle_asset_raw,
   banner, banner_asset, banner_asset_raw, stored_null_keys`,
);

type BannerSqlRow = {
  id: string;
  target?: string;
  start_date: string | null;
  end_date: string | null;
  link_1: string | null;
  link_2: string | null;
  link_3: string | null;
  link_4: string | null;
  link_5: string | null;
  link_kind_1: string | null;
  link_kind_2: string | null;
  link_kind_3: string | null;
  link_kind_4: string | null;
  link_kind_5: string | null;
  image_1: string | null;
  image_2: string | null;
  image_3: string | null;
  image_4: string | null;
  image_5: string | null;
  enabled_1: boolean | null;
  enabled_2: boolean | null;
  enabled_3: boolean | null;
  enabled_4: boolean | null;
  enabled_5: boolean | null;
  start_date_1: string | null;
  start_date_2: string | null;
  start_date_3: string | null;
  start_date_4: string | null;
  start_date_5: string | null;
  end_date_1: string | null;
  end_date_2: string | null;
  end_date_3: string | null;
  end_date_4: string | null;
  end_date_5: string | null;
  market: string | null;
  market_kind: string | null;
  null_fields: string[] | null;
  extra: Record<string, unknown> | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type TopBrandConfigSqlRow = {
  id: string;
  market: string | null;
  market_is_null: boolean | null;
  brands: unknown;
  brands_desktop: unknown;
  brands_mobile: unknown;
  extra: Record<string, unknown> | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type LandingRailSqlRow = {
  id: string;
  rail_id: string;
  market: string | null;
  market_kind: string | null;
  title: string | null;
  emoji: string | null;
  link: string | null;
  card_variant: string | null;
  position: number | null;
  position_text: string | null;
  position_kind: string | null;
  enabled: boolean | null;
  enabled_text: string | null;
  enabled_kind: string | null;
  brands: unknown;
  brands_desktop: unknown;
  brands_mobile: unknown;
  null_fields: string[] | null;
  extra: Record<string, unknown> | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type CardOfferSqlRow = {
  id: string;
  brand_id: string | null;
  brand_id_kind: string | null;
  brand_id_raw: unknown;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  offer_name: string | null;
  offer_name_display: string | null;
  logo: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  logo_circle: string | null;
  banner: string | null;
  banner_mobile: string | null;
  commission_store: string | number | null;
  commission_store_kind: string | null;
  commission_store_raw: unknown;
  product_type: unknown;
  stored_null_keys: string[] | null;
};

type CardBrandSqlRow = {
  id: string;
  brand_name: string | null;
  logo: string | null;
  logo_raw: unknown;
  logo_asset: unknown;
  logo_asset_raw: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  logo_circle_asset_raw: unknown;
  banner: string | null;
  banner_asset: unknown;
  banner_asset_raw: unknown;
  stored_null_keys: string[] | null;
};

const SLOT_KEYS = [
  'start_date',
  'end_date',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
] as const;

function mapBanner(row: BannerSqlRow): PublicCmsRow {
  const nullSet = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  if (row.target !== undefined) {
    out.target = row.target;
  }

  for (const idx of [1, 2, 3, 4, 5] as const) {
    const linkKey = `link_${idx}` as keyof BannerSqlRow;
    const val = row[linkKey] as string | null;
    out[linkKey] = nullSet.has(linkKey) ? null : (val ?? '');
  }

  for (const idx of [1, 2, 3, 4, 5] as const) {
    const kindKey = `link_kind_${idx}` as keyof BannerSqlRow;
    const val = row[kindKey] as string | null;
    out[kindKey] = nullSet.has(kindKey) ? null : (val ?? 'external');
  }

  for (const key of SLOT_KEYS) {
    const val = row[key];
    if (val !== null) {
      out[key] = val;
    } else if (nullSet.has(key)) {
      out[key] = null;
    }
  }

  if (row.market_kind === 'string') {
    out.market = row.market;
  } else if (row.market_kind === 'null') {
    out.market = null;
  }

  if (row.extra) {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }

  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = row.version;
  }

  return out;
}

function normalizeCuratedEntries(value: unknown): CuratedEntryRow[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry as CuratedEntryRow;
    }
    const record = entry as Record<string, unknown>;
    return {
      cashback: '',
      ...record,
    } as CuratedEntryRow;
  });
}

function mapTopBrandConfig(row: TopBrandConfigSqlRow): CuratedListRow {
  const out: Record<string, unknown> = {
    _id: row.id,
    market: row.market_is_null ? null : (row.market ?? 'TH'),
    brands: normalizeCuratedEntries(row.brands ?? []),
    brandsDesktop: normalizeCuratedEntries(row.brands_desktop ?? []),
    brandsMobile: normalizeCuratedEntries(row.brands_mobile ?? []),
  };

  if (row.extra) {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = row.version;
  }

  return out as CuratedListRow;
}

function mapLandingRail(row: LandingRailSqlRow): LandingRailRow {
  const nullSet = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = {
    _id: row.id,
    railId: row.rail_id,
    market: row.market_kind === 'null' ? null : (row.market ?? 'TH'),
    title: nullSet.has('title') ? null : (row.title ?? ''),
    emoji: nullSet.has('emoji') ? null : (row.emoji ?? ''),
    link: nullSet.has('link') ? null : (row.link ?? ''),
    cardVariant: nullSet.has('card_variant')
      ? null
      : (row.card_variant ?? 'brandLogoBadge'),
    position:
      row.position_kind === 'null'
        ? null
        : row.position_kind === 'string'
          ? row.position_text
          : (row.position ?? 0),
    enabled:
      row.enabled_kind === 'null'
        ? null
        : row.enabled_kind === 'string'
          ? row.enabled_text
          : (row.enabled ?? true),
    brands: nullSet.has('brands')
      ? null
      : normalizeCuratedEntries(row.brands ?? []),
    brandsDesktop: nullSet.has('brands_desktop')
      ? null
      : normalizeCuratedEntries(row.brands_desktop ?? []),
    brandsMobile: nullSet.has('brands_mobile')
      ? null
      : normalizeCuratedEntries(row.brands_mobile ?? []),
  };

  if (row.extra) {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = row.version;
  }

  return out as LandingRailRow;
}

function mapCardOffer(row: CardOfferSqlRow): PublicCmsRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  const setField = (
    key: (typeof TOP_BRAND_CARD_FIELDS)[number],
    value: unknown,
  ) => {
    if (value !== undefined && value !== null) {
      out[key] = value;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  if (row.brand_id_kind === 'raw') {
    setField('brand_id', row.brand_id_raw);
  } else {
    setField('brand_id', row.brand_id);
  }

  if (row.offer_id_kind === 'raw') {
    setField('offer_id', row.offer_id_raw);
  } else if (row.offer_id !== null) {
    setField(
      'offer_id',
      row.offer_id_kind === 'string'
        ? String(row.offer_id)
        : Number(row.offer_id),
    );
  } else {
    setField('offer_id', null);
  }

  setField('offer_name', row.offer_name);
  setField('offer_name_display', row.offer_name_display);
  setField('logo', row.logo);
  setField('logo_desktop', row.logo_desktop);
  setField('logo_mobile', row.logo_mobile);
  setField('logo_circle', row.logo_circle);
  setField('banner', row.banner);
  setField('banner_mobile', row.banner_mobile);

  if (row.commission_store_kind === 'raw') {
    setField('commission_store', row.commission_store_raw);
  } else if (row.commission_store !== null) {
    setField('commission_store', Number(row.commission_store));
  } else {
    setField('commission_store', null);
  }

  if (row.product_type !== null) {
    out.product_type = row.product_type;
  } else if (nullKeys.has('product_type')) {
    out.product_type = null;
  } else {
    out.product_type = [];
  }

  return out;
}

function mapCardBrand(row: CardBrandSqlRow): PublicCmsRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  const setField = (
    key: (typeof CARD_BRAND_FIELDS)[number],
    value: unknown,
  ) => {
    if (value !== undefined && value !== null) {
      out[key] = value;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  setField('brand_name', row.brand_name);
  setField('logo', row.logo_raw ?? row.logo);
  setField('logo_asset', row.logo_asset_raw ?? row.logo_asset);
  setField('logo_circle', row.logo_circle);
  setField(
    'logo_circle_asset',
    row.logo_circle_asset_raw ?? row.logo_circle_asset,
  );
  setField('banner', row.banner);
  setField('banner_asset', row.banner_asset_raw ?? row.banner_asset);

  return out;
}

/**
 * Direct-`pg` PostgreSQL adapter for `OfferPublicCmsReadPort`
 * (`0020_merchandising_banners.sql`, `0043_admin_adapter_order_and_missing_tables.sql`,
 * `0033_offers.sql`, `0032_brands.sql`, `0006_core_conversions.sql` + `0055`).
 */
export class PostgresOfferPublicCmsReadAdapter extends OfferPublicCmsReadPort {
  private readonly db: PgQueryExecutor;
  private readonly bannersTable: PgRawSql;
  private readonly allBrandBannersTable: PgRawSql;
  private readonly pageBannersTable: PgRawSql;
  private readonly topBrandsTable: PgRawSql;
  private readonly landingRailsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.bannersTable = pgTable('banners', schema);
    this.allBrandBannersTable = pgTable('all_brand_banners', schema);
    this.pageBannersTable = pgTable('specific_page_banners', schema);
    this.topBrandsTable = pgTable('top_brand_configs', schema);
    this.landingRailsTable = pgTable('landing_rail_configs', schema);
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  async findHomeBanner(market: string | null): Promise<PublicCmsRow | null> {
    const whereMarket =
      market === null
        ? pgSql`market_kind IS NULL`
        : pgSql`market_kind = 'string' AND market = ${market}`;

    const row = await this.db.queryOne<BannerSqlRow>(pgSql`
      SELECT ${BANNER_COLUMNS}
      FROM ${this.bannersTable}
      WHERE ${whereMarket}
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row ? mapBanner(row) : null;
  }

  async findPageBanner(
    target: SpecificPageBannerTarget,
    market: string | null,
  ): Promise<PublicCmsRow | null> {
    const whereMarket =
      market === null
        ? pgSql`market_kind IS NULL`
        : pgSql`market_kind = 'string' AND market = ${market}`;

    const row = await this.db.queryOne<BannerSqlRow>(pgSql`
      SELECT ${PAGE_BANNER_COLUMNS}
      FROM ${this.pageBannersTable}
      WHERE target = ${target}
        AND ${whereMarket}
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row ? mapBanner(row) : null;
  }

  async findLegacyAllBrandsBanner(): Promise<PublicCmsRow | null> {
    const row = await this.db.queryOne<BannerSqlRow>(pgSql`
      SELECT ${BANNER_COLUMNS}
      FROM ${this.allBrandBannersTable}
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row ? mapBanner(row) : null;
  }

  async findTopBrandConfig(
    market: string | null,
  ): Promise<CuratedListRow | null> {
    const whereMarket =
      market === null
        ? pgSql`market IS NULL AND COALESCE(market_is_null, false) = false`
        : pgSql`market = ${market}`;

    const row = await this.db.queryOne<TopBrandConfigSqlRow>(pgSql`
      SELECT id, market, market_is_null, brands, brands_desktop, brands_mobile,
             extra, version, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
      FROM ${this.topBrandsTable}
      WHERE ${whereMarket}
      ORDER BY seq ASC
      LIMIT 1
    `);
    return row ? mapTopBrandConfig(row) : null;
  }

  async findEnabledLandingRails(
    market: string | null,
  ): Promise<LandingRailRow[]> {
    const whereMarket =
      market === null
        ? pgSql`market_kind IS NULL`
        : pgSql`market_kind = 'string' AND market = ${market}`;

    const rows = await this.db.query<LandingRailSqlRow>(pgSql`
      SELECT id, rail_id, market, market_kind, title, emoji, link,
             card_variant, position, position_text, position_kind,
             enabled, enabled_text, enabled_kind,
             brands, brands_desktop, brands_mobile,
             null_fields, extra, version,
             ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
      FROM ${this.landingRailsTable}
      WHERE enabled IS DISTINCT FROM false
        AND ${whereMarket}
      ORDER BY seq ASC
    `);
    return rows.map(mapLandingRail);
  }

  async findLiveCardOffersByIds(
    ids: readonly string[],
  ): Promise<PublicCmsRow[]> {
    const hexIds = ids.map((id) => asObjectIdHex(id));
    if (hexIds.length === 0) return [];

    const rows = await this.db.query<CardOfferSqlRow>(pgSql`
      SELECT ${CARD_OFFER_COLUMNS}
      FROM ${this.offersTable}
      WHERE id = ANY(${hexIds}::text[])
        AND disabled IS DISTINCT FROM true
        AND status IS DISTINCT FROM 'pending_review'
        AND status IS DISTINCT FROM 'rejected'
        AND partner_availability IS DISTINCT FROM 'unavailable'
        AND cashback_allowed IS DISTINCT FROM false
    `);
    return rows.map(mapCardOffer);
  }

  async findLiveCardOffersByOfferIds(
    offerIds: readonly number[],
  ): Promise<PublicCmsRow[]> {
    const intIds = offerIds.filter(
      (id) => typeof id === 'number' && Number.isSafeInteger(id),
    );
    if (intIds.length === 0) return [];

    const rows = await this.db.query<CardOfferSqlRow>(pgSql`
      SELECT ${CARD_OFFER_COLUMNS}
      FROM ${this.offersTable}
      WHERE offer_id = ANY(${intIds}::bigint[])
        AND offer_id_raw IS NULL
        AND COALESCE(offer_id_kind, 'number') = 'number'
        AND disabled IS DISTINCT FROM true
        AND status IS DISTINCT FROM 'pending_review'
        AND status IS DISTINCT FROM 'rejected'
        AND partner_availability IS DISTINCT FROM 'unavailable'
        AND cashback_allowed IS DISTINCT FROM false
    `);
    return rows.map(mapCardOffer);
  }

  async findCardBrands(brandIds: readonly string[]): Promise<PublicCmsRow[]> {
    const hexIds = brandIds.map((id) => asObjectIdHex(id));
    if (hexIds.length === 0) return [];

    const rows = await this.db.query<CardBrandSqlRow>(pgSql`
      SELECT ${CARD_BRAND_COLUMNS}
      FROM ${this.brandsTable}
      WHERE id = ANY(${hexIds}::text[])
        AND disabled IS DISTINCT FROM true
    `);
    return rows.map(mapCardBrand);
  }

  async rankApprovedConversionOfferIds(
    since: Date,
    limit: number,
  ): Promise<unknown[]> {
    if (limit <= 0) return [];
    const approvedStatuses = approvedConversionStatusMongoMatch().$in;
    const rows = await this.db.query<{ offer_id_key: unknown }>(pgSql`
      SELECT CASE
               WHEN offer_id_raw IS NOT NULL THEN offer_id_raw
               ELSE to_jsonb(offer_id)
             END AS offer_id_key
      FROM ${this.conversionsTable}
      WHERE conversion_status = ANY(${approvedStatuses}::text[])
        AND datetime_conversion >= ${since.toISOString()}::timestamptz
      GROUP BY 1
      ORDER BY COUNT(*) DESC
      LIMIT ${limit}
    `);
    return rows.map((row) => row.offer_id_key);
  }
}
