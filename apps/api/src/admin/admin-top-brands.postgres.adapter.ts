import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  MAX_TOP_BRANDS,
  resolveDeviceBrandEntries,
  type TopBrandConfigLike,
} from 'src/offer/top-brand.contract';

import {
  AdminTopBrandsPort,
  type ActivityBrandRow,
  type ActivityOfferRow,
  type ListedBrandRow,
  type ListedOfferRow,
  type OfferBrandLinkRow,
  type TopBrandConfigRow,
  type TopBrandListEntry,
  type TopBrandScope,
} from './admin-top-brands.port';

const CONFIGS_TABLE = 'top_brand_configs';
const OFFERS_TABLE = 'offers';
const BRANDS_TABLE = 'brands';

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type TopBrandConfigSqlRow = {
  id: string;
  market: string | null;
  market_is_null: boolean | null;
  brands: unknown;
  brands_desktop: unknown;
  brands_mobile: unknown;
  extra: unknown;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type ListedBrandSqlRow = {
  id: string;
  brand_name: string | null;
  logo: string | null;
  logo_asset: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  banner: string | null;
  banner_asset: unknown;
  extra: unknown;
};

type OfferBrandLinkSqlRow = {
  id: string;
  brand_id: string | null;
  extra: unknown;
};

type ActivityOfferSqlRow = {
  id: string;
  offer_name: string | null;
  brand_id: string | null;
  extra: unknown;
};

type ActivityBrandSqlRow = {
  id: string;
  brand_name: string | null;
  extra: unknown;
};

const OFFER_SELECT_COLS = pgRaw(
  `id, offer_id, merchant_id, offer_name, description, preview_url,
   merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
   currency, cap_currency, logo, logo_asset, lookup_value, validation_terms,
   payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
   tracking_days, confirm_days, flow_type, tracking_subtitle,
   confirm_subtitle, ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
   marketplace_store_offer, categories, categories_normalized, countries,
   countries_iso, commissions, special_commissions, tracking_link,
   provider_offer_id, provider_merchant_id,
   manual_policy_reserved_by_offer_id, commission_tracking, tracking_type,
   directory_page, logo_desktop, logo_mobile, offer_name_display,
   brand_color, banner, banner_asset, logo_circle, disabled, disabled_text,
   commission_store, fee_mode, competitor_rates, max_cap, banner_mobile,
   "type", extra_store, extra_store_sort, extra_point, product_type,
   all_product_types, upsize_start_date, upsize_end_date, upsize_start_time,
   upsize_end_time, upsize_special_commission, upsize_max_cap,
   partner_currency_held, upsize_all_product_types, upsize_product_types,
   source, sync_mode, provider_external_id, partner_display_name,
   partner_description, partner_availability, ${utcCol('partner_last_synced_at')},
   partner_last_sync_state, partner_last_sync_error, partner_hidden_reason,
   ${utcCol('partner_hidden_at')}, partner_hidden_by_type, partner_hidden_by_id,
   partner_hidden_by_label, partner_hidden_was_live, tracking_hop_class,
   ${utcCol('tracking_hop_probed_at')}, tracking_hop_status, tracking_hop_host,
   tracking_hop_error, tracking_hop_remap_previous_offer_id,
   tracking_hop_remap_next_offer_id, ${utcCol('tracking_relinked_at')},
   tracking_relink_from_offer_id, tracking_relink_to_offer_id,
   tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
   tracking_liveness_applied_by_label, ${utcCol('tracking_liveness_applied_at')},
   tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
   cashback_allowed, consecutive_mint_failures,
   ${utcCol('mint_circuit_last_failure_at')}, ${utcCol('mint_circuit_updated_at')},
   affiliate_network_id, deeplink_store_id, status, reviewed_by,
   ${utcCol('reviewed_at')}, rejection_reason, ${utcCol('ops_alerted_at')},
   brand_id, is_global, is_platform, default_country, policy_category_id,
   custom_terms, note_to_user, app_deeplink, offer_display_tags,
   terms, extra, ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const OFFER_NUMERIC_FIELDS = new Set([
  'offer_id',
  'merchant_id',
  'is_require_approval',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'commission_store',
  'max_cap',
  'extra_store_sort',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
  'tracking_hop_status',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'consecutive_mint_failures',
]);

const OFFER_TIMESTAMP_FIELDS = new Map<string, string>([
  ['datetime_updated', 'datetime_updated'],
  ['datetime_created', 'datetime_created'],
  ['partner_last_synced_at', 'partner_last_synced_at'],
  ['partner_hidden_at', 'partner_hidden_at'],
  ['tracking_hop_probed_at', 'tracking_hop_probed_at'],
  ['tracking_relinked_at', 'tracking_relinked_at'],
  ['tracking_liveness_applied_at', 'tracking_liveness_applied_at'],
  ['mint_circuit_last_failure_at', 'mint_circuit_last_failure_at'],
  ['mint_circuit_updated_at', 'mint_circuit_updated_at'],
  ['reviewed_at', 'reviewed_at'],
  ['ops_alerted_at', 'ops_alerted_at'],
  ['created_at', 'createdAt'],
  ['updated_at', 'updatedAt'],
]);

function reviveJsonDates(value: unknown): unknown {
  if (typeof value === 'string' && TIMESTAMP_PATTERN.test(value)) {
    return new Date(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(reviveJsonDates);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, reviveJsonDates(v)]),
  );
}

function extraObjectOf(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return reviveJsonDates(raw) as Record<string, unknown>;
  }
  return {};
}

function rowToConfig(row: TopBrandConfigSqlRow): TopBrandConfigRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.market_is_null === true) {
    out.market = null;
  } else if (row.market !== null) {
    out.market = row.market;
  }
  if (row.brands !== null) out.brands = row.brands;
  if (row.brands_desktop !== null) out.brandsDesktop = row.brands_desktop;
  if (row.brands_mobile !== null) out.brandsMobile = row.brands_mobile;
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.version !== null) out.__v = Number(row.version);
  Object.assign(out, extra);
  return out as TopBrandConfigRow;
}

function rowToLeanOffer(raw: Record<string, unknown>): ListedOfferRow {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'extra' || value === null || value === undefined) continue;
    if (key === 'id') {
      out._id = value;
      continue;
    }
    if (key === 'disabled_text') {
      out.disabled = value;
      continue;
    }
    const tsKey = OFFER_TIMESTAMP_FIELDS.get(key);
    if (tsKey !== undefined) {
      out[tsKey] = new Date(String(value));
      continue;
    }
    if (OFFER_NUMERIC_FIELDS.has(key)) {
      out[key] = typeof value === 'number' ? value : Number(value);
      continue;
    }
    out[key] = value;
  }
  Object.assign(out, extraObjectOf(raw.extra));
  return out as ListedOfferRow;
}

function reviveAssetDates(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if (typeof record.uploaded_at !== 'string') return raw;
  const parsed = new Date(record.uploaded_at);
  return Number.isNaN(parsed.getTime())
    ? raw
    : { ...record, uploaded_at: parsed };
}

function rowToListedBrand(row: ListedBrandSqlRow): ListedBrandRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.brand_name !== null) out.brand_name = row.brand_name;
  else if (Object.prototype.hasOwnProperty.call(extra, 'brand_name')) {
    out.brand_name = extra.brand_name;
  }
  if (row.logo !== null) out.logo = row.logo;
  else if (Object.prototype.hasOwnProperty.call(extra, 'logo')) {
    out.logo = extra.logo;
  }
  if (row.logo_asset !== null)
    out.logo_asset = reviveAssetDates(row.logo_asset);
  else if (Object.prototype.hasOwnProperty.call(extra, 'logo_asset')) {
    out.logo_asset = reviveAssetDates(extra.logo_asset);
  }
  if (row.logo_circle !== null) out.logo_circle = row.logo_circle;
  else if (Object.prototype.hasOwnProperty.call(extra, 'logo_circle')) {
    out.logo_circle = extra.logo_circle;
  }
  if (row.logo_circle_asset !== null) {
    out.logo_circle_asset = reviveAssetDates(row.logo_circle_asset);
  } else if (Object.prototype.hasOwnProperty.call(extra, 'logo_circle_asset')) {
    out.logo_circle_asset = reviveAssetDates(extra.logo_circle_asset);
  }
  if (row.banner !== null) out.banner = row.banner;
  else if (Object.prototype.hasOwnProperty.call(extra, 'banner')) {
    out.banner = extra.banner;
  }
  if (row.banner_asset !== null)
    out.banner_asset = reviveAssetDates(row.banner_asset);
  else if (Object.prototype.hasOwnProperty.call(extra, 'banner_asset')) {
    out.banner_asset = reviveAssetDates(extra.banner_asset);
  }
  return out as ListedBrandRow;
}

function rowToOfferBrandLink(row: OfferBrandLinkSqlRow): OfferBrandLinkRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.brand_id !== null) {
    out.brand_id = row.brand_id;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'brand_id')) {
    out.brand_id = extra.brand_id;
  } else if (extra.brand_id_is_null === true) {
    out.brand_id = null;
  }
  return out as OfferBrandLinkRow;
}

function rowToActivityOffer(row: ActivityOfferSqlRow): ActivityOfferRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.offer_name !== null) {
    out.offer_name = row.offer_name;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'offer_name')) {
    out.offer_name = extra.offer_name;
  }
  if (row.brand_id !== null) {
    out.brand_id = row.brand_id;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'brand_id')) {
    out.brand_id = extra.brand_id;
  } else if (extra.brand_id_is_null === true) {
    out.brand_id = null;
  }
  return out as ActivityOfferRow;
}

function rowToActivityBrand(row: ActivityBrandSqlRow): ActivityBrandRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.brand_name !== null) {
    out.brand_name = row.brand_name;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'brand_name')) {
    out.brand_name = extra.brand_name;
  }
  return out as ActivityBrandRow;
}

function filterListEntries(list: unknown, offerId: string): unknown {
  if (!Array.isArray(list)) return list;
  return list.filter(
    (entry) =>
      typeof entry !== 'object' ||
      entry === null ||
      (entry as { offerId?: unknown }).offerId !== offerId,
  );
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminTopBrandsPort}
 * backed by `top_brand_configs` (`0043`), `offers` (`0033` + `0043`), and `brands` (`0032` + `0043`).
 */
export class PostgresAdminTopBrandsAdapter extends AdminTopBrandsPort {
  private readonly db: PgPoolExecutor;
  private readonly configsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.configsTable = pgTable(CONFIGS_TABLE, schema);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
    this.brandsTable = pgTable(BRANDS_TABLE, schema);
  }

  async syncOfferTopBrandMembership(
    offerId: string,
    enabled: boolean,
  ): Promise<void> {
    const id = String(offerId ?? '').trim();
    if (!id) return;

    const nowIso = new Date().toISOString();
    await this.db.runInPoolTransaction(async (tx: PgQueryExecutor) => {
      const existing = await tx.queryOne<TopBrandConfigSqlRow>(
        pgSql`SELECT id, market, market_is_null, brands, brands_desktop, brands_mobile,
                     extra, version, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
              FROM ${this.configsTable}
              ORDER BY seq ASC NULLS LAST, id ASC
              LIMIT 1
              FOR UPDATE`,
      );

      if (!enabled) {
        if (!existing) return;
        const nextBrands = filterListEntries(existing.brands, id);
        const nextDesktop = filterListEntries(existing.brands_desktop, id);
        const nextMobile = filterListEntries(existing.brands_mobile, id);
        await tx.execute(
          pgSql`UPDATE ${this.configsTable}
                SET brands = ${nextBrands === null ? null : JSON.stringify(nextBrands)}::jsonb,
                    brands_desktop = ${nextDesktop === null ? null : JSON.stringify(nextDesktop)}::jsonb,
                    brands_mobile = ${nextMobile === null ? null : JSON.stringify(nextMobile)}::jsonb,
                    updated_at = ${nowIso}::timestamptz
                WHERE id = ${existing.id}`,
        );
        return;
      }

      const configLike: TopBrandConfigLike | null = existing
        ? {
            ...(existing.brands !== null
              ? { brands: existing.brands as TopBrandConfigLike['brands'] }
              : {}),
            ...(existing.brands_desktop !== null
              ? {
                  brandsDesktop:
                    existing.brands_desktop as TopBrandConfigLike['brandsDesktop'],
                }
              : {}),
            ...(existing.brands_mobile !== null
              ? {
                  brandsMobile:
                    existing.brands_mobile as TopBrandConfigLike['brandsMobile'],
                }
              : {}),
          }
        : null;

      const desktop = resolveDeviceBrandEntries(configLike, 'desktop');
      const mobile = resolveDeviceBrandEntries(configLike, 'mobile');
      const alreadyDesktop = desktop.some((entry) => entry.offerId === id);
      const alreadyMobile = mobile.some((entry) => entry.offerId === id);
      if (alreadyDesktop && alreadyMobile) return;

      const newEntry = { offerId: id, cashback: '' };
      if (!alreadyDesktop && desktop.length >= MAX_TOP_BRANDS) {
        throw new BadRequestException(
          `Top brands is limited to ${MAX_TOP_BRANDS} offers. Remove one from Top brands setup before enabling Top Brand.`,
        );
      }
      if (!alreadyMobile && mobile.length >= MAX_TOP_BRANDS) {
        throw new BadRequestException(
          `Top brands is limited to ${MAX_TOP_BRANDS} offers. Remove one from Top brands setup before enabling Top Brand.`,
        );
      }

      const nextDesktop = alreadyDesktop ? desktop : [...desktop, newEntry];
      const nextMobile = alreadyMobile ? mobile : [...mobile, newEntry];
      const desktopJson = JSON.stringify(nextDesktop);
      const mobileJson = JSON.stringify(nextMobile);

      if (existing) {
        await tx.execute(
          pgSql`UPDATE ${this.configsTable}
                SET brands = ${desktopJson}::jsonb,
                    brands_desktop = ${desktopJson}::jsonb,
                    brands_mobile = ${mobileJson}::jsonb,
                    updated_at = ${nowIso}::timestamptz
                WHERE id = ${existing.id}`,
        );
      } else {
        const newId = new Types.ObjectId().toHexString();
        await tx.execute(
          pgSql`INSERT INTO ${this.configsTable} (
                  id, brands, brands_desktop, brands_mobile, version, created_at, updated_at
                ) VALUES (
                  ${newId}, ${desktopJson}::jsonb, ${desktopJson}::jsonb, ${mobileJson}::jsonb,
                  0, ${nowIso}::timestamptz, ${nowIso}::timestamptz
                )`,
        );
      }
    });
  }

  async mirrorTopBrandExtraStoreFlags(
    memberOfferIds: readonly string[],
  ): Promise<void> {
    const validIds = [
      ...new Set(
        memberOfferIds
          .map((id) => String(id ?? '').trim())
          .filter((id) => isValidObjectIdHex(id))
          .map((id) => normalizeObjectIdHex(id)),
      ),
    ];
    const nowIso = new Date().toISOString();

    if (validIds.length === 0) {
      await this.db.execute(
        pgSql`UPDATE ${this.offersTable}
              SET extra_store = false, updated_at = ${nowIso}::timestamptz
              WHERE extra_store = true`,
      );
      return;
    }

    await this.db.execute(
      pgSql`UPDATE ${this.offersTable}
            SET extra_store = true, updated_at = ${nowIso}::timestamptz
            WHERE id = ANY(${validIds}::text[])`,
    );
    await this.db.execute(
      pgSql`UPDATE ${this.offersTable}
            SET extra_store = false, updated_at = ${nowIso}::timestamptz
            WHERE extra_store = true AND NOT (id = ANY(${validIds}::text[]))`,
    );
  }

  async topBrandConfig(
    scope: TopBrandScope,
  ): Promise<TopBrandConfigRow | null> {
    const whereClause =
      scope.by === 'any-market'
        ? pgSql`TRUE`
        : pgSql`market_is_null IS DISTINCT FROM true AND market = ${scope.market}`;
    const row = await this.db.queryOne<TopBrandConfigSqlRow>(
      pgSql`SELECT id, market, market_is_null, brands, brands_desktop, brands_mobile,
                   extra, version, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
            FROM ${this.configsTable}
            WHERE ${whereClause}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );
    return row ? rowToConfig(row) : null;
  }

  async writeTopBrandLists(
    scope: TopBrandScope,
    desktop: TopBrandListEntry[],
    mobile: TopBrandListEntry[],
  ): Promise<TopBrandConfigRow | null> {
    const nowIso = new Date().toISOString();
    const desktopJson = JSON.stringify(desktop);
    const mobileJson = JSON.stringify(mobile);
    const whereClause =
      scope.by === 'any-market'
        ? pgSql`TRUE`
        : pgSql`market_is_null IS DISTINCT FROM true AND market = ${scope.market}`;

    return this.db.runInPoolTransaction(async (tx: PgQueryExecutor) => {
      const existing = await tx.queryOne<TopBrandConfigSqlRow>(
        pgSql`SELECT id, market, market_is_null, brands, brands_desktop, brands_mobile,
                     extra, version, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
              FROM ${this.configsTable}
              WHERE ${whereClause}
              ORDER BY seq ASC NULLS LAST, id ASC
              LIMIT 1
              FOR UPDATE`,
      );

      if (existing !== null) {
        if (scope.by === 'market') {
          await tx.execute(
            pgSql`UPDATE ${this.configsTable}
                  SET brands = ${desktopJson}::jsonb,
                      brands_desktop = ${desktopJson}::jsonb,
                      brands_mobile = ${mobileJson}::jsonb,
                      market = ${scope.market},
                      market_is_null = NULL,
                      updated_at = ${nowIso}::timestamptz
                  WHERE id = ${existing.id}`,
          );
        } else {
          await tx.execute(
            pgSql`UPDATE ${this.configsTable}
                  SET brands = ${desktopJson}::jsonb,
                      brands_desktop = ${desktopJson}::jsonb,
                      brands_mobile = ${mobileJson}::jsonb,
                      updated_at = ${nowIso}::timestamptz
                  WHERE id = ${existing.id}`,
          );
        }
        return rowToConfig(existing);
      }

      const newId = new Types.ObjectId().toHexString();
      const marketVal = scope.by === 'market' ? scope.market : 'TH';
      await tx.execute(
        pgSql`INSERT INTO ${this.configsTable} (
                id, market, brands, brands_desktop, brands_mobile,
                version, created_at, updated_at
              ) VALUES (
                ${newId}, ${marketVal}, ${desktopJson}::jsonb, ${desktopJson}::jsonb,
                ${mobileJson}::jsonb, 0, ${nowIso}::timestamptz, ${nowIso}::timestamptz
              )`,
      );
      return null;
    });
  }

  async listedOffers(offerIds: readonly string[]): Promise<ListedOfferRow[]> {
    const ids = offerIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${OFFER_SELECT_COLS}
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToLeanOffer);
  }

  async listedBrands(brandIds: readonly string[]): Promise<ListedBrandRow[]> {
    const ids = brandIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<ListedBrandSqlRow>(
      pgSql`SELECT id, brand_name, logo, logo_asset, logo_circle,
                   logo_circle_asset, banner, banner_asset, extra
            FROM ${this.brandsTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY id ASC`,
    );
    return rows.map(rowToListedBrand);
  }

  async offerBrandLinks(
    offerIds: readonly string[],
  ): Promise<OfferBrandLinkRow[]> {
    const ids = offerIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<OfferBrandLinkSqlRow>(
      pgSql`SELECT id, brand_id, extra
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToOfferBrandLink);
  }

  async activityOffers(
    offerIds: readonly string[],
  ): Promise<ActivityOfferRow[]> {
    const ids = offerIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<ActivityOfferSqlRow>(
      pgSql`SELECT id, offer_name, brand_id, extra
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToActivityOffer);
  }

  async activityBrands(
    brandIds: readonly string[],
  ): Promise<ActivityBrandRow[]> {
    const ids = brandIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<ActivityBrandSqlRow>(
      pgSql`SELECT id, brand_name, extra
            FROM ${this.brandsTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY id ASC`,
    );
    return rows.map(rowToActivityBrand);
  }
}
