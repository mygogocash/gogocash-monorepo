import { Types } from 'mongoose';

import {
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { NormalizedLandingRail } from 'src/offer/landing-rail.contract';

import {
  AdminCuratedListsPort,
  type CuratableOfferRow,
  type LandingRailRow,
  type RailOfferRow,
  type RailScope,
  type RailWriteResult,
} from './admin-curated-lists.port';

const RAILS_TABLE = 'landing_rail_configs';
const OFFERS_TABLE = 'offers';

type RailSqlRow = {
  id: string;
  rail_id: string;
  title: string | null;
  emoji: string | null;
  link: string | null;
  card_variant: string | null;
  position: string | number | null;
  position_kind: string | null;
  position_text: string | null;
  enabled: boolean | null;
  enabled_kind: string | null;
  enabled_text: string | null;
  market: string | null;
  market_kind: string | null;
  brands: unknown;
  brands_desktop: unknown;
  brands_mobile: unknown;
  null_fields: string[] | null;
  extra: unknown;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type CuratableOfferSqlRow = {
  id: string;
  disabled: boolean | null;
  disabled_text: string | null;
  status: string | null;
  countries_iso: unknown;
  countries: string | null;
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

function rowToRail(row: RailSqlRow): LandingRailRow {
  const nulls = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = {
    _id: row.id,
    railId: row.rail_id,
  };

  if (row.title !== null) out.title = row.title;
  else if (nulls.has('title')) out.title = null;

  if (row.emoji !== null) out.emoji = row.emoji;
  else if (nulls.has('emoji')) out.emoji = null;

  if (row.link !== null) out.link = row.link;
  else if (nulls.has('link')) out.link = null;

  if (row.card_variant !== null) out.cardVariant = row.card_variant;
  else if (nulls.has('cardVariant')) out.cardVariant = null;

  if (row.position_kind === 'null') out.position = null;
  else if (row.position_kind === 'string' && row.position_text !== null) {
    out.position = row.position_text;
  } else if (row.position_kind === 'number' && row.position !== null) {
    out.position = Number(row.position);
  }

  if (row.enabled_kind === 'null') out.enabled = null;
  else if (row.enabled_kind === 'string' && row.enabled_text !== null) {
    out.enabled = row.enabled_text;
  } else if (row.enabled_kind === 'boolean' && row.enabled !== null) {
    out.enabled = row.enabled;
  }

  if (row.market_kind === 'null') out.market = null;
  else if (row.market_kind === 'string' && row.market !== null) {
    out.market = row.market;
  }

  if (row.brands !== null) out.brands = row.brands;
  else if (nulls.has('brands')) out.brands = null;

  if (row.brands_desktop !== null) out.brandsDesktop = row.brands_desktop;
  else if (nulls.has('brandsDesktop')) out.brandsDesktop = null;

  if (row.brands_mobile !== null) out.brandsMobile = row.brands_mobile;
  else if (nulls.has('brandsMobile')) out.brandsMobile = null;

  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.version !== null) out.__v = Number(row.version);

  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    Object.assign(out, row.extra);
  }

  return out as LandingRailRow;
}

function rowToRailOffer(raw: Record<string, unknown>): RailOfferRow {
  const out: Record<string, unknown> = {
    is_require_approval: 0,
    tracking_period_mode: 'auto',
    flow_type: 'three_step',
    marketplace_store_offer: false,
    competitor_rates: [],
    commissions: [],
    countries_iso: [],
    merchant_domains: [],
    product_type: [],
    special_commissions: [],
    extra_point: 1,
    upsize_start_date: null,
    upsize_end_date: null,
    upsize_start_time: null,
    upsize_end_time: null,
    upsize_special_commission: null,
    upsize_max_cap: null,
    source: 'involve',
    partner_availability: 'unknown',
    partner_last_sync_state: 'never',
    affiliate_network_id: null,
    deeplink_store_id: null,
    status: 'approved',
    is_global: false,
    is_platform: false,
  };

  for (const [key, value] of Object.entries(raw)) {
    if (key === 'extra' || value === null || value === undefined) continue;
    if (key === 'id') {
      out._id = value;
      continue;
    }
    if (key === 'disabled_text') {
      const normalized = String(value).toLowerCase();
      if (normalized === 'true') out.disabled = true;
      else if (normalized === 'false') out.disabled = false;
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

  if (
    raw.extra !== null &&
    raw.extra !== undefined &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    for (const [k, v] of Object.entries(raw.extra as Record<string, unknown>)) {
      if (k === 'commission_store') {
        const parsed = Number(v);
        out.commission_store = Number.isFinite(parsed) ? parsed : v;
      } else if (k === 'disabled') {
        out.disabled = v === true || String(v).toLowerCase() === 'true';
      } else {
        out[k] = v;
      }
    }
  }

  return out as RailOfferRow;
}

function rowToCuratableOffer(raw: CuratableOfferSqlRow): CuratableOfferRow {
  const out: Record<string, unknown> = {
    _id: raw.id,
  };
  if (raw.disabled !== null) out.disabled = raw.disabled;
  else if (raw.disabled_text !== null) out.disabled = raw.disabled_text;
  if (raw.status !== null) out.status = raw.status;
  if (raw.countries_iso !== null) out.countries_iso = raw.countries_iso;
  if (raw.countries !== null) out.countries = raw.countries;

  if (
    raw.extra !== null &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    const extra = raw.extra as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(extra, 'disabled')) {
      out.disabled = extra.disabled;
    }
    if (Object.prototype.hasOwnProperty.call(extra, 'status')) {
      out.status = extra.status;
    }
    if (Object.prototype.hasOwnProperty.call(extra, 'countries_iso')) {
      out.countries_iso = extra.countries_iso;
    }
    if (Object.prototype.hasOwnProperty.call(extra, 'countries')) {
      out.countries = extra.countries;
    }
  }
  return out as CuratableOfferRow;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminCuratedListsPort}
 * backed by `landing_rail_configs` (`0020` + `0043`) and `offers` (`0033` + `0043`).
 */
export class PostgresAdminCuratedListsAdapter extends AdminCuratedListsPort {
  private readonly db: PgPoolExecutor;
  private readonly railsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.railsTable = pgTable(RAILS_TABLE, schema);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
  }

  async landingRails(scope: RailScope): Promise<LandingRailRow[]> {
    const whereClause =
      scope.by === 'every-market'
        ? pgSql`TRUE`
        : pgSql`market_kind = 'string' AND market = ${scope.market}`;
    const rows = await this.db.query<RailSqlRow>(
      pgSql`SELECT id, rail_id, title, emoji, link, card_variant,
                   position, position_kind, position_text,
                   enabled, enabled_kind, enabled_text,
                   market, market_kind,
                   brands, brands_desktop, brands_mobile,
                   null_fields, extra, version,
                   ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
            FROM ${this.railsTable}
            WHERE ${whereClause}
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToRail);
  }

  async removeLandingRailsExcept(
    scope: RailScope,
    keepRailIds: readonly string[],
  ): Promise<void> {
    const scopeClause =
      scope.by === 'every-market'
        ? pgSql`TRUE`
        : pgSql`market_kind = 'string' AND market = ${scope.market}`;
    const keepIds = [...keepRailIds];
    const whereParts: PgSqlFragment[] = [scopeClause];
    if (keepIds.length > 0) {
      whereParts.push(pgSql`NOT (rail_id = ANY(${keepIds}::text[]))`);
    }
    await this.db.execute(
      pgSql`DELETE FROM ${this.railsTable} WHERE ${pgJoin(whereParts, ' AND ')}`,
    );
  }

  async writeLandingRail(
    scope: RailScope,
    rail: NormalizedLandingRail,
  ): Promise<RailWriteResult> {
    const nowIso = new Date().toISOString();
    const brandsJson = JSON.stringify(rail.brands);
    const brandsDesktopJson = JSON.stringify(rail.brandsDesktop);
    const brandsMobileJson = JSON.stringify(rail.brandsMobile);

    try {
      const existing =
        scope.by === 'every-market'
          ? await this.db.queryOne<{ id: string }>(
              pgSql`SELECT id
                    FROM ${this.railsTable}
                    WHERE rail_id = ${rail.railId}
                    ORDER BY CASE
                      WHEN market_kind IS NULL THEN 0
                      WHEN market_kind = 'null' THEN 1
                      ELSE 2
                    END, market COLLATE "C" ASC NULLS FIRST, seq ASC NULLS LAST, id ASC
                    LIMIT 1`,
            )
          : await this.db.queryOne<{ id: string }>(
              pgSql`SELECT id
                    FROM ${this.railsTable}
                    WHERE rail_id = ${rail.railId}
                      AND market_kind = 'string'
                      AND market = ${scope.market}
                    LIMIT 1`,
            );

      if (existing !== null) {
        await this.db.execute(
          pgSql`UPDATE ${this.railsTable}
                SET title = ${rail.title},
                    emoji = ${rail.emoji},
                    link = ${rail.link},
                    card_variant = ${rail.cardVariant},
                    position = ${rail.position},
                    position_kind = 'number',
                    position_text = NULL,
                    enabled = ${rail.enabled},
                    enabled_kind = 'boolean',
                    enabled_text = NULL,
                    brands = ${brandsJson}::jsonb,
                    brands_desktop = ${brandsDesktopJson}::jsonb,
                    brands_mobile = ${brandsMobileJson}::jsonb,
                    null_fields = NULL,
                    updated_at = ${nowIso}::timestamptz
                WHERE id = ${existing.id}`,
        );
        return 'written';
      }

      const id = new Types.ObjectId().toHexString();
      const targetMarket = scope.by === 'market' ? scope.market : 'TH';
      await this.db.execute(
        pgSql`INSERT INTO ${this.railsTable} (
                id, rail_id, title, emoji, link, card_variant,
                position, position_kind, enabled, enabled_kind,
                market, market_kind,
                brands, brands_desktop, brands_mobile,
                version, created_at, updated_at
              ) VALUES (
                ${id}, ${rail.railId}, ${rail.title}, ${rail.emoji}, ${rail.link}, ${rail.cardVariant},
                ${rail.position}, 'number', ${rail.enabled}, 'boolean',
                ${targetMarket}, 'string',
                ${brandsJson}::jsonb, ${brandsDesktopJson}::jsonb, ${brandsMobileJson}::jsonb,
                0, ${nowIso}::timestamptz, ${nowIso}::timestamptz
              )`,
      );
      return 'written';
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async railOffers(offerIds: readonly string[]): Promise<RailOfferRow[]> {
    const ids = offerIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${OFFER_SELECT_COLS}
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToRailOffer);
  }

  async curatableOffers(
    offerIds: readonly string[],
  ): Promise<CuratableOfferRow[]> {
    const ids = offerIds.map((id) => normalizeObjectIdHex(id));
    if (ids.length === 0) return [];
    const rows = await this.db.query<CuratableOfferSqlRow>(
      pgSql`SELECT id, disabled, disabled_text, status, countries_iso, countries, extra
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(rowToCuratableOffer);
  }
}
