import { dedupeStrings, utcColSql as utcCol } from 'src/common/pg-row-decoders';
import {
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
import { countryIsoInTokens } from 'src/utils/country';
import { parseMarketListFilter } from 'src/utils/market';

import {
  OfferBrowseReadPort,
  type OfferBrowsePage,
  type OfferBrowseQuery,
  type OfferBrowseRow,
} from './offer-browse-read.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const PLAIN_INT = /^-?(0|[1-9][0-9]*)$/;
const PG_BIGINT_MIN = -9223372036854775808n;
const PG_BIGINT_MAX = 9223372036854775807n;

const PUBLIC_LIST_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, source, offer_name, offer_name_display,
   lookup_value, categories, countries, is_global, is_platform,
   offer_display_tags, commission_store, product_type, logo, logo_desktop,
   logo_mobile, logo_circle, banner, banner_mobile, logo_asset, banner_asset,
   extra_store, disabled, status, brand_id, upsize_start_date,
   upsize_end_date, upsize_start_time, upsize_end_time,
   upsize_special_commission, upsize_max_cap, upsize_all_product_types,
   upsize_product_types`,
);

const DEDUPE_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, source, brand_id, offer_name,
   offer_name_display, commission_store, cashback_allowed,
   consecutive_mint_failures, ${utcCol('mint_circuit_last_failure_at')}`,
);

const PUBLIC_DETAIL_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, offer_name, description, currency, logo,
   categories, countries, countries_raw, commissions, commission_tracking, tracking_type,
   logo_desktop, logo_mobile, offer_name_display, banner, logo_circle,
   commission_store, max_cap, banner_mobile, extra_store, extra_point,
   product_type, all_product_types, upsize_start_date, upsize_end_date,
   upsize_start_time, upsize_end_time, upsize_special_commission,
   upsize_max_cap, upsize_all_product_types, upsize_product_types, source,
   brand_id, is_global, is_platform, default_country, policy_category_id,
   custom_terms, note_to_user, offer_display_tags, validation_terms,
   payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
   tracking_days, confirm_days, flow_type, tracking_subtitle,
   confirm_subtitle, competitor_rates`,
);

const ALL_OFFER_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, offer_name, description, preview_url,
   merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
   currency, cap_currency, logo, logo_asset, lookup_value, validation_terms,
   payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
   tracking_days, confirm_days, flow_type, tracking_subtitle,
   confirm_subtitle, ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
   marketplace_store_offer, categories, categories_normalized, countries,
   countries_raw, countries_iso, commissions, special_commissions, tracking_link,
   provider_offer_id, provider_merchant_id,
   manual_policy_reserved_by_offer_id, commission_tracking, tracking_type,
   directory_page, logo_desktop, logo_mobile, offer_name_display,
   brand_color, banner, banner_asset, logo_circle, disabled,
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
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const NUMERIC_FIELDS = new Set([
  'offer_id',
  'merchant_id',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'commission_store',
  'max_cap',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
]);

const TIMESTAMP_FIELDS = new Map<string, string>([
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

function revivePartnerCurrencyHeld(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.since !== 'string') return obj;
  const parsed = new Date(obj.since);
  if (Number.isNaN(parsed.getTime())) return obj;
  return { ...obj, since: parsed };
}

function mapOfferRow(raw: Record<string, unknown>): OfferBrowseRow {
  const row: Record<string, unknown> = {};
  const hasCountriesRaw =
    raw.countries_raw !== null && raw.countries_raw !== undefined;
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    if (key === 'countries_raw') {
      row.countries = value;
      continue;
    }
    if (key === 'countries' && hasCountriesRaw) {
      continue;
    }
    if (key === 'id') {
      row._id = value;
      continue;
    }
    const tsTarget = TIMESTAMP_FIELDS.get(key);
    if (tsTarget !== undefined) {
      row[tsTarget] = new Date(String(value));
      continue;
    }
    if (NUMERIC_FIELDS.has(key)) {
      row[key] = typeof value === 'number' ? value : Number(value);
      continue;
    }
    if (key === 'partner_currency_held') {
      row[key] = revivePartnerCurrencyHeld(value);
      continue;
    }
    row[key] = value;
  }
  return row as OfferBrowseRow;
}

function activeOfferPredicate(): PgSqlFragment {
  return pgSql`disabled IS NOT TRUE
    AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
    AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
    AND cashback_allowed IS NOT FALSE`;
}

function countriesIsoAnyPredicate(tokens: readonly string[]): PgSqlFragment {
  return pgSql`(countries_iso IS NOT NULL
    AND jsonb_typeof(countries_iso) = 'array'
    AND jsonb_exists_any(countries_iso, ${[...tokens]}::text[]))`;
}

function parsePgBigintLiteral(text: string): string | null {
  if (!PLAIN_INT.test(text)) return null;
  try {
    const parsed = BigInt(text);
    if (parsed < PG_BIGINT_MIN || parsed > PG_BIGINT_MAX) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function buildSearchPredicate(search: string, isAdmin: boolean): PgSqlFragment {
  const lower = search.toLowerCase();
  const arms: PgSqlFragment[] = [
    pgSql`strpos(lower(coalesce(offer_name, '')), ${lower}) > 0`,
    pgSql`strpos(lower(coalesce(offer_name_display, '')), ${lower}) > 0`,
    ...(isAdmin
      ? [pgSql`strpos(lower(coalesce(partner_display_name, '')), ${lower}) > 0`]
      : []),
    pgSql`strpos(lower(coalesce(categories, '')), ${lower}) > 0`,
    pgSql`strpos(lower(coalesce(lookup_value, '')), ${lower}) > 0`,
    pgSql`strpos(lower(coalesce(countries, '')), ${lower}) > 0`,
  ];

  const trimmed = search.trim();
  const bigintText = parsePgBigintLiteral(trimmed);
  if (bigintText !== null) {
    arms.push(pgSql`offer_id = ${bigintText}::bigint`);
  }
  if (OBJECT_ID_HEX.test(trimmed)) {
    arms.push(pgSql`id = ${trimmed.toLowerCase()}`);
  }
  return pgSql`(${pgJoin(arms, ' OR ')})`;
}

function buildCategoryPredicate(category: string): PgSqlFragment {
  const lower = category.toLowerCase();
  return pgSql`(
    strpos(lower(coalesce(categories, '')), ${lower}) > 0
    OR (
      offer_display_tags IS NOT NULL
      AND jsonb_typeof(offer_display_tags) = 'object'
      AND jsonb_typeof(offer_display_tags -> 'brand_category_enabled') = 'boolean'
      AND (offer_display_tags ->> 'brand_category_enabled') = 'true'
      AND strpos(lower(coalesce(offer_display_tags ->> 'brand_category_label', '')), ${lower}) > 0
    )
  )`;
}

function buildBrowsePredicates(
  query: OfferBrowseQuery,
  excludeIds: readonly string[],
): PgSqlFragment {
  const admin = query.scope.kind === 'admin' ? query.scope : null;
  const clauses: PgSqlFragment[] = [];

  if (query.search) {
    clauses.push(buildSearchPredicate(query.search, admin !== null));
  }
  if (query.category) {
    clauses.push(buildCategoryPredicate(query.category));
  }
  const countryTokens = countryIsoInTokens(query.country);
  if (countryTokens) {
    clauses.push(
      pgSql`(is_global IS TRUE OR ${countriesIsoAnyPredicate(countryTokens)})`,
    );
  }

  if (!admin) {
    clauses.push(activeOfferPredicate());
  } else {
    if (admin.status) {
      clauses.push(pgSql`status = ${admin.status}`);
    }
    if (admin.source) {
      clauses.push(pgSql`source = ${admin.source}`);
    }
    const countrySet = admin.countrySet ?? 'all';
    if (countrySet !== 'all') {
      if (countrySet.length === 0) {
        clauses.push(pgSql`FALSE`);
      } else {
        const scopeTokens = [...countrySet, 'INTERNATIONAL', 'GLOBAL'];
        clauses.push(
          pgSql`(is_global IS TRUE OR ${countriesIsoAnyPredicate(scopeTokens)})`,
        );
      }
    }
    const marketFilter = parseMarketListFilter(admin.market);
    if (marketFilter) {
      clauses.push(
        countriesIsoAnyPredicate([marketFilter, 'INTERNATIONAL', 'GLOBAL']),
      );
    }
  }

  if (excludeIds.length > 0) {
    clauses.push(pgSql`NOT (id = ANY(${[...excludeIds]}::text[]))`);
  }

  if (clauses.length === 0) return pgSql`TRUE`;
  return pgJoin(clauses, ' AND ');
}

/**
 * `OfferBrowseReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `0033_offers.sql`. Every query is parameterized and store failures throw.
 */
export class PostgresOfferBrowseReadAdapter extends OfferBrowseReadPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
  }

  async findMarketDedupeCandidates(
    query: OfferBrowseQuery,
  ): Promise<OfferBrowseRow[]> {
    const where = buildBrowsePredicates(query, []);
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${DEDUPE_COLUMNS}
            FROM ${this.offersTable}
            WHERE ${where}`,
    );
    return rows.map(mapOfferRow);
  }

  async findPage(
    query: OfferBrowseQuery,
    page: OfferBrowsePage,
  ): Promise<OfferBrowseRow[]> {
    const admin = query.scope.kind === 'admin';
    const where = buildBrowsePredicates(query, page.excludeIds);
    const cols = admin ? ALL_OFFER_COLUMNS : PUBLIC_LIST_COLUMNS;
    const order = admin
      ? pgRaw(
          'datetime_created DESC NULLS LAST, offer_name_display ASC NULLS FIRST, offer_name ASC NULLS FIRST, id ASC',
        )
      : pgRaw('id ASC');

    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${cols}
            FROM ${this.offersTable}
            WHERE ${where}
            ORDER BY ${order}
            OFFSET ${page.skip}
            LIMIT ${page.limit}`,
    );
    return rows.map((raw) => {
      const mapped = mapOfferRow(raw);
      if (!admin) {
        if (mapped.is_global === undefined) mapped.is_global = false;
        if (mapped.is_platform === undefined) mapped.is_platform = false;
        if (mapped.product_type === undefined) mapped.product_type = [];
        if (mapped.status === undefined) mapped.status = 'approved';
      } else {
        const defaults: Record<string, unknown> = {
          affiliate_network_id: null,
          commissions: [],
          competitor_rates: [],
          deeplink_store_id: null,
          extra_point: 1,
          flow_type: 'three_step',
          is_global: false,
          is_platform: false,
          is_require_approval: 0,
          marketplace_store_offer: false,
          merchant_domains: [],
          partner_availability: 'unknown',
          partner_last_sync_state: 'never',
          product_type: [],
          special_commissions: [],
          status: 'approved',
          tracking_period_mode: 'auto',
          upsize_end_date: null,
          upsize_end_time: null,
          upsize_max_cap: null,
          upsize_special_commission: null,
          upsize_start_date: null,
          upsize_start_time: null,
        };
        for (const [k, v] of Object.entries(defaults)) {
          if (mapped[k] === undefined) mapped[k] = v;
        }
      }
      return mapped;
    });
  }

  async countMatching(
    query: OfferBrowseQuery,
    excludeIds: readonly string[],
  ): Promise<number> {
    const where = buildBrowsePredicates(query, excludeIds);
    const row = await this.db.queryOne<{ total: number | string }>(
      pgSql`SELECT count(*)::int AS total
            FROM ${this.offersTable}
            WHERE ${where}`,
    );
    return Number(row?.total ?? 0);
  }

  async findLiveOfferIds(ids: readonly string[]): Promise<string[]> {
    const uniqueIds = dedupeStrings(ids);
    if (uniqueIds.length === 0) return [];
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.offersTable}
            WHERE id = ANY(${uniqueIds}::text[])
              AND ${activeOfferPredicate()}`,
    );
    return rows.map((row) => row.id);
  }

  async findPublicDetail(id: string): Promise<OfferBrowseRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${PUBLIC_DETAIL_COLUMNS}
            FROM ${this.offersTable}
            WHERE id = ${id}
              AND ${activeOfferPredicate()}
              AND source IS DISTINCT FROM 'manual'
              AND offer_id IS NOT NULL AND offer_id > 0
              AND merchant_id IS NOT NULL AND merchant_id > 0
            LIMIT 1`,
    );
    return row ? mapOfferRow(row) : null;
  }

  async findAdminDetail(id: string): Promise<OfferBrowseRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${ALL_OFFER_COLUMNS}
            FROM ${this.offersTable}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row ? mapOfferRow(row) : null;
  }
}
