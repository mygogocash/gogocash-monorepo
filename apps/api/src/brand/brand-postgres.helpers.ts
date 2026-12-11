import { Types } from 'mongoose';

import {
  hydrateOfferRow,
  mapOfferRowToStored,
  type OfferSqlRow,
} from 'src/admin/admin-offer-postgres.helpers';
import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { countryIsoInTokens, toIso2Server } from 'src/utils/country';

export const BRAND_UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export type PgBrandFullRow = {
  id: string;
  seq: string | number | null;
  brand_name: string | null;
  brand_slug: string | null;
  former_slugs: string[] | null;
  default_country: string | null;
  is_global: boolean | null;
  countries: string[] | null;
  countries_kind: string | null;
  countries_raw: unknown;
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
  stored_null_keys: string[] | null;
  version: number | null;
  extra: Record<string, unknown> | null;
};

export const BRAND_FULL_SELECT_SQL = pgRaw(`
  id,
  seq,
  brand_name,
  brand_slug,
  former_slugs,
  default_country,
  is_global,
  countries,
  countries_kind,
  countries_raw,
  logo,
  logo_raw,
  logo_asset,
  logo_asset_raw,
  logo_circle,
  logo_circle_asset,
  logo_circle_asset_raw,
  banner,
  banner_asset,
  banner_asset_raw,
  description,
  categories,
  shop_slug,
  shop_status,
  shop_visible,
  fulfillment_owner,
  support_email,
  support_url,
  return_policy,
  shipping_policy,
  disabled,
  route_mode,
  main_links,
  program_orders,
  switched_off,
  to_char(created_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS updated_at_iso,
  stored_null_keys,
  version,
  extra
`);

export type PgBrandOfferSqlRow = OfferSqlRow & {
  seq?: string | number | null;
  countries_kind?: string | null;
  offer_id_kind?: string | null;
  offer_id_raw?: unknown;
  brand_id_kind?: string | null;
  brand_id_raw?: unknown;
  source_kind?: string | null;
  max_cap_kind?: string | null;
  max_cap_raw?: unknown;
  commission_store_kind?: string | null;
  commission_store_raw?: unknown;
  upsize_max_cap_kind?: string | null;
  upsize_max_cap_raw?: unknown;
  stored_null_keys?: string[] | null;
  version?: number | null;
};

export const BRAND_OFFER_SELECT_SQL = pgRaw(`
  id, offer_id, merchant_id, offer_name, description, preview_url,
  merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
  currency, cap_currency, logo, logo_asset, lookup_value, validation_terms,
  payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
  tracking_days, confirm_days, flow_type, tracking_subtitle, confirm_subtitle,
  to_char(datetime_updated AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS datetime_updated,
  to_char(datetime_created AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS datetime_created,
  marketplace_store_offer, categories, categories_normalized, countries,
  countries_iso, commissions, special_commissions, tracking_link,
  provider_offer_id, provider_merchant_id, manual_policy_reserved_by_offer_id,
  commission_tracking, tracking_type, directory_page, logo_desktop,
  logo_mobile, offer_name_display, brand_color, banner, banner_asset,
  logo_circle, disabled, commission_store, fee_mode, competitor_rates,
  max_cap, banner_mobile, "type", extra_store, extra_store_sort, extra_point,
  product_type, all_product_types, upsize_start_date, upsize_end_date,
  upsize_start_time, upsize_end_time, upsize_special_commission,
  upsize_max_cap, partner_currency_held, upsize_all_product_types,
  upsize_product_types, source, sync_mode, provider_external_id,
  partner_display_name, partner_description, partner_availability,
  to_char(partner_last_synced_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS partner_last_synced_at,
  partner_last_sync_state, partner_last_sync_error, partner_hidden_reason,
  to_char(partner_hidden_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS partner_hidden_at,
  partner_hidden_by_type, partner_hidden_by_id, partner_hidden_by_label,
  partner_hidden_was_live, tracking_hop_class,
  to_char(tracking_hop_probed_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS tracking_hop_probed_at,
  tracking_hop_status, tracking_hop_host, tracking_hop_error,
  tracking_hop_remap_previous_offer_id, tracking_hop_remap_next_offer_id,
  to_char(tracking_relinked_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS tracking_relinked_at,
  tracking_relink_from_offer_id, tracking_relink_to_offer_id,
  tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
  tracking_liveness_applied_by_label,
  to_char(tracking_liveness_applied_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS tracking_liveness_applied_at,
  tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
  cashback_allowed, consecutive_mint_failures,
  to_char(mint_circuit_last_failure_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS mint_circuit_last_failure_at,
  to_char(mint_circuit_updated_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS mint_circuit_updated_at,
  affiliate_network_id, deeplink_store_id, status, reviewed_by,
  to_char(reviewed_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS reviewed_at,
  rejection_reason,
  to_char(ops_alerted_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS ops_alerted_at,
  brand_id, is_global, is_platform, default_country, policy_category_id,
  custom_terms, note_to_user, app_deeplink, offer_display_tags,
  to_char(created_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS updated_at,
  extra, disabled_text,
  countries_kind, offer_id_kind, offer_id_raw, brand_id_kind, brand_id_raw,
  source_kind, max_cap_kind, max_cap_raw,
  commission_store_kind, commission_store_raw,
  upsize_max_cap_kind, upsize_max_cap_raw,
  stored_null_keys, version
`);

export type PgBrandRouteSqlRow = {
  id: string;
  brand_id: string;
  integration_id: string;
  country: string;
  priority: number | null;
  enabled: boolean | null;
  created_at_iso: string | null;
  updated_at_iso: string | null;
};

export function toObjectIdHex(value: unknown, field = '_id'): string {
  if (value instanceof Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const raw = (value as { toHexString: () => unknown }).toHexString();
    if (typeof raw === 'string' && OBJECT_ID_HEX.test(raw)) {
      return raw.toLowerCase();
    }
  }
  throw new TypeError(
    `Cast to ObjectId failed for value "${String(value)}" at path "${field}"`,
  );
}

export function decodeBrandCountriesField(
  row: Pick<
    PgBrandFullRow,
    'countries' | 'countries_kind' | 'countries_raw' | 'stored_null_keys'
  >,
): { readonly present: boolean; readonly value: unknown } {
  if (row.countries_kind === 'absent') {
    return { present: false, value: undefined };
  }
  if (row.countries_kind === 'null') {
    return { present: true, value: null };
  }
  if (row.countries_raw !== null && row.countries_raw !== undefined) {
    return { present: true, value: row.countries_raw };
  }
  if (row.countries !== null) {
    return { present: true, value: row.countries };
  }
  if (new Set(row.stored_null_keys ?? []).has('countries')) {
    return { present: true, value: null };
  }
  return { present: false, value: undefined };
}

export function decodeBrandRow(
  row: PgBrandFullRow,
  fields?: readonly string[],
): Record<string, unknown> {
  const storedNulls = new Set(row.stored_null_keys ?? []);
  const want = fields ? new Set(fields) : null;
  const full: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  const assign = (key: string, val: unknown) => {
    if (want && !want.has(key)) return;
    if (val !== null && val !== undefined) {
      full[key] = val;
    } else if (storedNulls.has(key)) {
      full[key] = null;
    }
  };

  assign('brand_name', row.brand_name);
  assign('brand_slug', row.brand_slug);
  assign('former_slugs', row.former_slugs);
  assign('default_country', row.default_country);
  assign('is_global', row.is_global);

  if (!want || want.has('countries')) {
    const decodedCountries = decodeBrandCountriesField(row);
    if (decodedCountries.present) {
      full.countries = decodedCountries.value;
    }
  }

  assign(
    'logo',
    row.logo_raw !== null && row.logo_raw !== undefined
      ? row.logo_raw
      : row.logo,
  );
  assign(
    'logo_asset',
    row.logo_asset_raw !== null && row.logo_asset_raw !== undefined
      ? row.logo_asset_raw
      : row.logo_asset,
  );
  assign('logo_circle', row.logo_circle);
  assign(
    'logo_circle_asset',
    row.logo_circle_asset_raw !== null &&
      row.logo_circle_asset_raw !== undefined
      ? row.logo_circle_asset_raw
      : row.logo_circle_asset,
  );
  assign('banner', row.banner);
  assign(
    'banner_asset',
    row.banner_asset_raw !== null && row.banner_asset_raw !== undefined
      ? row.banner_asset_raw
      : row.banner_asset,
  );
  assign('description', row.description);
  assign('categories', row.categories);
  assign('shop_slug', row.shop_slug);
  assign('shop_status', row.shop_status);
  assign('shop_visible', row.shop_visible);
  assign('fulfillment_owner', row.fulfillment_owner);
  assign('support_email', row.support_email);
  assign('support_url', row.support_url);
  assign('return_policy', row.return_policy);
  assign('shipping_policy', row.shipping_policy);
  assign('disabled', row.disabled);
  assign('route_mode', row.route_mode);
  assign('main_links', row.main_links);
  assign('program_orders', row.program_orders);
  assign('switched_off', row.switched_off);
  assign(
    'createdAt',
    row.created_at_iso !== null ? new Date(row.created_at_iso) : null,
  );
  assign(
    'updatedAt',
    row.updated_at_iso !== null ? new Date(row.updated_at_iso) : null,
  );

  if (row.version !== null && (!want || want.has('__v'))) {
    full.__v = row.version;
  }

  if (row.extra && typeof row.extra === 'object') {
    const rawOverrides =
      row.extra._pg_raw_overrides &&
      typeof row.extra._pg_raw_overrides === 'object' &&
      !Array.isArray(row.extra._pg_raw_overrides)
        ? (row.extra._pg_raw_overrides as Record<string, unknown>)
        : {};
    for (const [k, v] of Object.entries(rawOverrides)) {
      if (!want || want.has(k)) {
        full[k] = v;
      }
    }
    for (const [k, v] of Object.entries(row.extra)) {
      if (k === '_pg_raw_overrides') continue;
      if (!want || want.has(k)) {
        full[k] = v;
      }
    }
  }

  return full;
}

export function decodeOfferRowForBrand(
  row: PgBrandOfferSqlRow,
  options: { readonly hydrate?: boolean; readonly minimize?: boolean } = {},
): Record<string, unknown> {
  const stored = mapOfferRowToStored(row);
  if (typeof stored._id === 'string' && OBJECT_ID_HEX.test(stored._id)) {
    stored._id = new Types.ObjectId(stored._id);
  }
  if (
    row.brand_id_kind !== 'string' &&
    typeof stored.brand_id === 'string' &&
    OBJECT_ID_HEX.test(stored.brand_id)
  ) {
    stored.brand_id = new Types.ObjectId(stored.brand_id);
  }
  if (row.brand_id_kind === 'raw' && row.brand_id_raw !== undefined) {
    stored.brand_id = row.brand_id_raw;
  }
  if (row.offer_id_kind === 'raw' && row.offer_id_raw !== undefined) {
    stored.offer_id = row.offer_id_raw;
  }
  if (row.max_cap_kind === 'raw' && row.max_cap_raw !== undefined) {
    stored.max_cap = row.max_cap_raw;
  }
  if (
    row.commission_store_kind === 'raw' &&
    row.commission_store_raw !== undefined
  ) {
    stored.commission_store = row.commission_store_raw;
  }
  if (
    row.upsize_max_cap_kind === 'raw' &&
    row.upsize_max_cap_raw !== undefined
  ) {
    stored.upsize_max_cap = row.upsize_max_cap_raw;
  }
  if (row.countries_kind === 'absent') {
    delete stored.countries;
  }
  if (Array.isArray(row.stored_null_keys)) {
    for (const k of row.stored_null_keys) {
      if (!Object.prototype.hasOwnProperty.call(stored, k)) {
        stored[k] = null;
      }
    }
  }
  if (row.version !== null && row.version !== undefined) {
    stored.__v = row.version;
  }
  if (!options.hydrate) {
    return stored;
  }
  const hydrated = hydrateOfferRow(stored, {
    minimize: options.minimize ?? false,
  });
  if (
    row.brand_id_kind !== 'string' &&
    typeof hydrated.brand_id === 'string' &&
    OBJECT_ID_HEX.test(hydrated.brand_id)
  ) {
    hydrated.brand_id = new Types.ObjectId(hydrated.brand_id);
  }
  return hydrated;
}

export function decodeBrandRouteRow(
  row: PgBrandRouteSqlRow,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    brand_id: new Types.ObjectId(row.brand_id),
    integration_id: new Types.ObjectId(row.integration_id),
    country: row.country,
  };
  if (row.priority !== null) out.priority = Number(row.priority);
  if (row.enabled !== null) out.enabled = row.enabled;
  if (row.created_at_iso !== null) out.createdAt = new Date(row.created_at_iso);
  if (row.updated_at_iso !== null) out.updatedAt = new Date(row.updated_at_iso);
  return out;
}

/** Predicate matching a `brands` row with NO stored `countries` key (`{ countries: { $exists: false } }`). */
export function brandHasNoCountriesSql(): PgSqlFragment {
  return pgSql`(
    countries IS NULL
    AND countries_raw IS NULL
    AND (
      countries_kind = 'absent'
      OR (
        countries_kind IS NULL
        AND NOT ('countries' = ANY(COALESCE(stored_null_keys, '{}')))
      )
    )
  )`;
}

/**
 * Predicate matching MongoDB's `{ countries: readCountries }` equality for
 * `BrandCountriesPort.replaceCountriesIfUnchanged`.
 */
export function brandCountriesMatchSql(readCountries: unknown): PgSqlFragment {
  if (readCountries === undefined) {
    return brandHasNoCountriesSql();
  }
  if (readCountries === null) {
    return pgSql`(
      countries_kind = 'null'
      OR ${brandHasNoCountriesSql()}
      OR (
        countries_raw IS NOT NULL
        AND jsonb_typeof(countries_raw) = 'array'
        AND countries_raw @> '[null]'::jsonb
      )
    )`;
  }
  if (typeof readCountries === 'string') {
    const asJsonScalar = JSON.stringify(readCountries);
    const asJsonArray = JSON.stringify([readCountries]);
    return pgSql`(
      (countries_kind = 'string' AND countries_raw = ${asJsonScalar}::jsonb)
      OR (
        countries IS NOT NULL
        AND ${readCountries} = ANY(countries)
      )
      OR (
        countries_raw IS NOT NULL
        AND jsonb_typeof(countries_raw) = 'array'
        AND countries_raw @> ${asJsonArray}::jsonb
      )
    )`;
  }
  if (Array.isArray(readCountries)) {
    if (readCountries.every((item) => typeof item === 'string')) {
      const arr = [...readCountries];
      return pgSql`(
        countries IS NOT NULL
        AND countries = ${arr}::text[]
        AND countries_raw IS NULL
        AND (countries_kind IS NULL OR countries_kind = 'array')
      )`;
    }
    const rawJson = JSON.stringify(readCountries);
    return pgSql`(countries_raw IS NOT NULL AND countries_raw = ${rawJson}::jsonb)`;
  }
  const scalarJson = JSON.stringify(readCountries);
  return pgSql`(countries_raw IS NOT NULL AND countries_raw = ${scalarJson}::jsonb)`;
}

/** SQL equivalent of `ACTIVE_OFFER_FILTER` (`disabled !== true`, etc.). */
export function activeOfferSql(alias = ''): PgSqlFragment {
  const col = (name: string) => pgRaw(alias ? `${alias}.${name}` : name);
  return pgSql`(
    ${col('disabled')} IS DISTINCT FROM TRUE
    AND (${col('disabled_text')} IS NULL OR ${col('disabled_text')} <> 'true')
    AND (${col('status')} IS NULL OR ${col('status')} NOT IN ('pending_review', 'rejected'))
    AND (${col('partner_availability')} IS NULL OR ${col('partner_availability')} <> 'unavailable')
    AND ${col('cashback_allowed')} IS DISTINCT FROM FALSE
  )`;
}

/** SQL equivalent of `countryEligibilityClause(country)` on `offers`. */
export function offerCountryEligibilityTokens(
  country: string | null | undefined,
): string[] | null {
  return countryIsoInTokens(country);
}

/** SQL predicate for `globalOrCountryIsoClause(tokens)`. */
export function offerCountryTokensMatchSql(
  tokens: readonly string[],
  alias = '',
): PgSqlFragment {
  const col = (name: string) => pgRaw(alias ? `${alias}.${name}` : name);
  const jsonTokens = [...tokens];
  return pgSql`(
    ${col('is_global')} IS TRUE
    OR (
      ${col('countries_iso')} IS NOT NULL
      AND jsonb_typeof(${col('countries_iso')}) = 'array'
      AND ${col('countries_iso')} ?| ${jsonTokens}::text[]
    )
  )`;
}

export function normalizeBrandSlugValue(value: string): string {
  return value.trim().toLowerCase();
}

export function toIso2TokensForCountrySet(
  countries: readonly string[],
): string[] {
  const out: string[] = [];
  for (const c of countries) {
    const code = toIso2Server(c);
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}
