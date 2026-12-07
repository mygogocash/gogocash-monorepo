import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
  pgRaw,
  pgSql,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

export const TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const RESERVED_OFFER_EXTRA_KEYS = new Set([
  '_pg_null_fields',
  '_pg_source_is_null',
  '_pg_raw_overrides',
]);

export type OfferSqlRow = {
  id: string;
  offer_id: string | number | null;
  merchant_id: string | number | null;
  offer_name: string | null;
  description: string | null;
  preview_url: string | null;
  merchant_domains: string[] | null;
  shop_now_url: string | null;
  allows_deep_linking: boolean | null;
  is_require_approval: number | null;
  currency: string | null;
  cap_currency: string | null;
  logo: string | null;
  logo_asset: unknown;
  lookup_value: string | null;
  validation_terms: string | number | null;
  payment_terms: string | number | null;
  tracking_period_mode: string | null;
  tracking_mode: string | null;
  confirm_mode: string | null;
  tracking_days: string | number | null;
  confirm_days: string | number | null;
  flow_type: string | null;
  tracking_subtitle: string | null;
  confirm_subtitle: string | null;
  datetime_updated: string | null;
  datetime_created: string | null;
  marketplace_store_offer: boolean | null;
  categories: string | null;
  categories_normalized: string | null;
  countries: string | null;
  countries_iso: unknown;
  commissions: unknown;
  special_commissions: unknown;
  tracking_link: string | null;
  provider_offer_id: string | number | null;
  provider_merchant_id: string | number | null;
  manual_policy_reserved_by_offer_id: string | number | null;
  commission_tracking: string | null;
  tracking_type: string | null;
  directory_page: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  offer_name_display: string | null;
  brand_color: string | null;
  banner: string | null;
  banner_asset: unknown;
  logo_circle: string | null;
  disabled: boolean | null;
  commission_store: string | number | null;
  fee_mode: string | null;
  competitor_rates: unknown;
  max_cap: string | number | null;
  banner_mobile: string | null;
  type: string | null;
  extra_store: boolean | null;
  extra_store_sort: number | null;
  extra_point: string | number | null;
  product_type: unknown;
  all_product_types: boolean | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  upsize_special_commission: string | number | null;
  upsize_max_cap: string | number | null;
  partner_currency_held: unknown;
  upsize_all_product_types: boolean | null;
  upsize_product_types: unknown;
  source: string | null;
  sync_mode: string | null;
  provider_external_id: string | null;
  partner_display_name: string | null;
  partner_description: string | null;
  partner_availability: string | null;
  partner_last_synced_at: string | null;
  partner_last_sync_state: string | null;
  partner_last_sync_error: string | null;
  partner_hidden_reason: string | null;
  partner_hidden_at: string | null;
  partner_hidden_by_type: string | null;
  partner_hidden_by_id: string | null;
  partner_hidden_by_label: string | null;
  partner_hidden_was_live: boolean | null;
  tracking_hop_class: string | null;
  tracking_hop_probed_at: string | null;
  tracking_hop_status: number | null;
  tracking_hop_host: string | null;
  tracking_hop_error: string | null;
  tracking_hop_remap_previous_offer_id: string | number | null;
  tracking_hop_remap_next_offer_id: string | number | null;
  tracking_relinked_at: string | null;
  tracking_relink_from_offer_id: string | number | null;
  tracking_relink_to_offer_id: string | number | null;
  tracking_liveness_applied_by_type: string | null;
  tracking_liveness_applied_by_id: string | null;
  tracking_liveness_applied_by_label: string | null;
  tracking_liveness_applied_at: string | null;
  tracking_liveness_unhide_override_reason: string | null;
  tracking_liveness_skip_auto_hide: boolean | null;
  cashback_allowed: boolean | null;
  consecutive_mint_failures: number | null;
  mint_circuit_last_failure_at: string | null;
  mint_circuit_updated_at: string | null;
  affiliate_network_id: string | null;
  deeplink_store_id: string | null;
  status: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  ops_alerted_at: string | null;
  brand_id: string | null;
  is_global: boolean | null;
  is_platform: boolean | null;
  default_country: string | null;
  policy_category_id: string | null;
  custom_terms: string | null;
  note_to_user: string | null;
  app_deeplink: string | null;
  offer_display_tags: unknown;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
  disabled_text: string | null;
};

export const OFFER_SELECT_SQL = pgRaw(`
  id, offer_id, merchant_id, offer_name, description, preview_url,
  merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
  currency, cap_currency, logo, logo_asset, lookup_value, validation_terms,
  payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
  tracking_days, confirm_days, flow_type, tracking_subtitle, confirm_subtitle,
  ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
  marketplace_store_offer, categories, categories_normalized, countries,
  countries_iso, commissions, special_commissions, tracking_link,
  provider_offer_id, provider_merchant_id, manual_policy_reserved_by_offer_id,
  commission_tracking, tracking_type, directory_page, logo_desktop,
  logo_mobile, offer_name_display, brand_color, banner, banner_asset,
  logo_circle, disabled, commission_store, fee_mode, competitor_rates,
  max_cap, banner_mobile, type, extra_store, extra_store_sort, extra_point,
  product_type, all_product_types, upsize_start_date, upsize_end_date,
  upsize_start_time, upsize_end_time, upsize_special_commission,
  upsize_max_cap, partner_currency_held, upsize_all_product_types,
  upsize_product_types, source, sync_mode, provider_external_id,
  partner_display_name, partner_description, partner_availability,
  ${utcCol('partner_last_synced_at')}, partner_last_sync_state,
  partner_last_sync_error, partner_hidden_reason, ${utcCol('partner_hidden_at')},
  partner_hidden_by_type, partner_hidden_by_id, partner_hidden_by_label,
  partner_hidden_was_live, tracking_hop_class, ${utcCol('tracking_hop_probed_at')},
  tracking_hop_status, tracking_hop_host, tracking_hop_error,
  tracking_hop_remap_previous_offer_id, tracking_hop_remap_next_offer_id,
  ${utcCol('tracking_relinked_at')}, tracking_relink_from_offer_id,
  tracking_relink_to_offer_id, tracking_liveness_applied_by_type,
  tracking_liveness_applied_by_id, tracking_liveness_applied_by_label,
  ${utcCol('tracking_liveness_applied_at')},
  tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
  cashback_allowed, consecutive_mint_failures,
  ${utcCol('mint_circuit_last_failure_at')}, ${utcCol('mint_circuit_updated_at')},
  affiliate_network_id, deeplink_store_id, status, reviewed_by,
  ${utcCol('reviewed_at')}, rejection_reason, ${utcCol('ops_alerted_at')},
  brand_id, is_global, is_platform, default_country, policy_category_id,
  custom_terms, note_to_user, app_deeplink, offer_display_tags,
  ${utcCol('created_at')}, ${utcCol('updated_at')}, extra, disabled_text
`);

export const OFFER_NUMERIC_FIELDS = new Set([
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

export const OFFER_DATE_FIELDS = new Set([
  'datetime_updated',
  'datetime_created',
  'partner_last_synced_at',
  'partner_hidden_at',
  'tracking_hop_probed_at',
  'tracking_relinked_at',
  'tracking_liveness_applied_at',
  'mint_circuit_last_failure_at',
  'mint_circuit_updated_at',
  'reviewed_at',
  'ops_alerted_at',
  'createdAt',
  'updatedAt',
]);

export const OFFER_JSONB_FIELDS = new Set([
  'logo_asset',
  'countries_iso',
  'commissions',
  'special_commissions',
  'banner_asset',
  'competitor_rates',
  'product_type',
  'partner_currency_held',
  'upsize_product_types',
  'offer_display_tags',
]);

const OFFER_ARRAY_DEFAULTS = new Set([
  'merchant_domains',
  'countries_iso',
  'commissions',
  'special_commissions',
  'competitor_rates',
  'product_type',
  'upsize_product_types',
]);

export const OFFER_STRING_FIELDS = new Set([
  'offer_name',
  'description',
  'preview_url',
  'shop_now_url',
  'currency',
  'cap_currency',
  'logo',
  'lookup_value',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  'categories',
  'categories_normalized',
  'countries',
  'tracking_link',
  'commission_tracking',
  'tracking_type',
  'directory_page',
  'logo_desktop',
  'logo_mobile',
  'offer_name_display',
  'brand_color',
  'banner',
  'logo_circle',
  'fee_mode',
  'banner_mobile',
  'type',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'source',
  'sync_mode',
  'provider_external_id',
  'partner_display_name',
  'partner_description',
  'partner_availability',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'partner_hidden_reason',
  'partner_hidden_by_type',
  'partner_hidden_by_id',
  'partner_hidden_by_label',
  'tracking_hop_class',
  'tracking_hop_host',
  'tracking_hop_error',
  'tracking_liveness_applied_by_type',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_by_label',
  'tracking_liveness_unhide_override_reason',
  'affiliate_network_id',
  'deeplink_store_id',
  'status',
  'reviewed_by',
  'rejection_reason',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'app_deeplink',
]);

export const OFFER_BOOL_FIELDS = new Set([
  'allows_deep_linking',
  'marketplace_store_offer',
  'disabled',
  'extra_store',
  'all_product_types',
  'upsize_all_product_types',
  'partner_hidden_was_live',
  'tracking_liveness_skip_auto_hide',
  'cashback_allowed',
  'is_global',
  'is_platform',
]);

const OFFER_SCHEMA_DEFAULTS: Readonly<Record<string, unknown>> = {
  is_require_approval: 0,
  tracking_period_mode: 'auto',
  flow_type: 'three_step',
  marketplace_store_offer: false,
  competitor_rates: [],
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

export function assertValidOfferId(offerId: string): string {
  if (typeof offerId !== 'string' || !isValidObjectIdHex(offerId)) {
    throw new Error(`Invalid offer id: ${String(offerId)}`);
  }
  return normalizeObjectIdHex(offerId);
}

export function reviveNestedDates(value: unknown): unknown {
  if (typeof value === 'string' && TIMESTAMP_PATTERN.test(value)) {
    return new Date(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(reviveNestedDates);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, reviveNestedDates(v)]),
  );
}

export function extraObjectOf(extra: unknown): Record<string, unknown> {
  return extra && typeof extra === 'object' && !Array.isArray(extra)
    ? (extra as Record<string, unknown>)
    : {};
}

function nullFieldsOf(extra: Record<string, unknown>): Set<string> {
  const raw = extra._pg_null_fields;
  return Array.isArray(raw)
    ? new Set(raw.filter((v): v is string => typeof v === 'string'))
    : new Set();
}

function rawOverridesOf(
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const raw = extra._pg_raw_overrides;
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (reviveNestedDates(raw) as Record<string, unknown>)
    : {};
}

export function mapOfferRowToStored(row: OfferSqlRow): Record<string, unknown> {
  const extra = extraObjectOf(row.extra);
  const nullFields = nullFieldsOf(extra);
  const rawOverrides = rawOverridesOf(extra);
  const out: Record<string, unknown> = { _id: row.id };

  const assign = (key: string, val: unknown) => {
    if (Object.prototype.hasOwnProperty.call(rawOverrides, key)) {
      out[key] = rawOverrides[key];
      return;
    }
    if (val !== null && val !== undefined) {
      out[key] = val;
    } else if (nullFields.has(key)) {
      out[key] = null;
    }
  };

  const num = (v: string | number | null) => (v !== null ? Number(v) : null);
  const dt = (v: string | null) => (v !== null ? new Date(v) : null);
  const jsn = (v: unknown) => (v !== null ? reviveDatesKeepEmpty(v) : null);

  assign('offer_id', num(row.offer_id));
  assign('merchant_id', num(row.merchant_id));
  assign('offer_name', row.offer_name);
  assign('description', row.description);
  assign('preview_url', row.preview_url);
  assign('merchant_domains', row.merchant_domains);
  assign('shop_now_url', row.shop_now_url);
  assign('allows_deep_linking', row.allows_deep_linking);
  assign('is_require_approval', num(row.is_require_approval));
  assign('currency', row.currency);
  assign('cap_currency', row.cap_currency);
  assign('logo', row.logo);
  assign('logo_asset', jsn(row.logo_asset));
  assign('lookup_value', row.lookup_value);
  assign('validation_terms', num(row.validation_terms));
  assign('payment_terms', num(row.payment_terms));
  assign('tracking_period_mode', row.tracking_period_mode);
  assign('tracking_mode', row.tracking_mode);
  assign('confirm_mode', row.confirm_mode);
  assign('tracking_days', num(row.tracking_days));
  assign('confirm_days', num(row.confirm_days));
  assign('flow_type', row.flow_type);
  assign('tracking_subtitle', row.tracking_subtitle);
  assign('confirm_subtitle', row.confirm_subtitle);
  assign('datetime_updated', dt(row.datetime_updated));
  assign('datetime_created', dt(row.datetime_created));
  assign('marketplace_store_offer', row.marketplace_store_offer);
  assign('categories', row.categories);
  assign('categories_normalized', row.categories_normalized);
  assign('countries', row.countries);
  assign('countries_iso', jsn(row.countries_iso));
  assign('commissions', jsn(row.commissions));
  assign('special_commissions', jsn(row.special_commissions));
  assign('tracking_link', row.tracking_link);
  assign('provider_offer_id', num(row.provider_offer_id));
  assign('provider_merchant_id', num(row.provider_merchant_id));
  assign(
    'manual_policy_reserved_by_offer_id',
    num(row.manual_policy_reserved_by_offer_id),
  );
  assign('commission_tracking', row.commission_tracking);
  assign('tracking_type', row.tracking_type);
  assign('directory_page', row.directory_page);
  assign('logo_desktop', row.logo_desktop);
  assign('logo_mobile', row.logo_mobile);
  assign('offer_name_display', row.offer_name_display);
  assign('brand_color', row.brand_color);
  assign('banner', row.banner);
  assign('banner_asset', jsn(row.banner_asset));
  assign('logo_circle', row.logo_circle);
  if (row.disabled_text !== null) {
    out.disabled = row.disabled_text;
  } else {
    assign('disabled', row.disabled);
  }
  assign('commission_store', num(row.commission_store));
  assign('fee_mode', row.fee_mode);
  assign('competitor_rates', jsn(row.competitor_rates));
  assign('max_cap', num(row.max_cap));
  assign('banner_mobile', row.banner_mobile);
  assign('type', row.type);
  assign('extra_store', row.extra_store);
  assign('extra_store_sort', num(row.extra_store_sort));
  assign('extra_point', num(row.extra_point));
  assign('product_type', jsn(row.product_type));
  assign('all_product_types', row.all_product_types);
  assign('upsize_start_date', row.upsize_start_date);
  assign('upsize_end_date', row.upsize_end_date);
  assign('upsize_start_time', row.upsize_start_time);
  assign('upsize_end_time', row.upsize_end_time);
  assign('upsize_special_commission', num(row.upsize_special_commission));
  assign('upsize_max_cap', num(row.upsize_max_cap));
  assign('partner_currency_held', jsn(row.partner_currency_held));
  assign('upsize_all_product_types', row.upsize_all_product_types);
  assign('upsize_product_types', jsn(row.upsize_product_types));
  if (extra._pg_source_is_null === true) {
    out.source = null;
  } else {
    assign('source', row.source);
  }
  assign('sync_mode', row.sync_mode);
  assign('provider_external_id', row.provider_external_id);
  assign('partner_display_name', row.partner_display_name);
  assign('partner_description', row.partner_description);
  assign('partner_availability', row.partner_availability);
  assign('partner_last_synced_at', dt(row.partner_last_synced_at));
  assign('partner_last_sync_state', row.partner_last_sync_state);
  assign('partner_last_sync_error', row.partner_last_sync_error);
  assign('partner_hidden_reason', row.partner_hidden_reason);
  assign('partner_hidden_at', dt(row.partner_hidden_at));
  assign('partner_hidden_by_type', row.partner_hidden_by_type);
  assign('partner_hidden_by_id', row.partner_hidden_by_id);
  assign('partner_hidden_by_label', row.partner_hidden_by_label);
  assign('partner_hidden_was_live', row.partner_hidden_was_live);
  assign('tracking_hop_class', row.tracking_hop_class);
  assign('tracking_hop_probed_at', dt(row.tracking_hop_probed_at));
  assign('tracking_hop_status', num(row.tracking_hop_status));
  assign('tracking_hop_host', row.tracking_hop_host);
  assign('tracking_hop_error', row.tracking_hop_error);
  assign(
    'tracking_hop_remap_previous_offer_id',
    num(row.tracking_hop_remap_previous_offer_id),
  );
  assign(
    'tracking_hop_remap_next_offer_id',
    num(row.tracking_hop_remap_next_offer_id),
  );
  assign('tracking_relinked_at', dt(row.tracking_relinked_at));
  assign(
    'tracking_relink_from_offer_id',
    num(row.tracking_relink_from_offer_id),
  );
  assign('tracking_relink_to_offer_id', num(row.tracking_relink_to_offer_id));
  assign(
    'tracking_liveness_applied_by_type',
    row.tracking_liveness_applied_by_type,
  );
  assign(
    'tracking_liveness_applied_by_id',
    row.tracking_liveness_applied_by_id,
  );
  assign(
    'tracking_liveness_applied_by_label',
    row.tracking_liveness_applied_by_label,
  );
  assign('tracking_liveness_applied_at', dt(row.tracking_liveness_applied_at));
  assign(
    'tracking_liveness_unhide_override_reason',
    row.tracking_liveness_unhide_override_reason,
  );
  assign(
    'tracking_liveness_skip_auto_hide',
    row.tracking_liveness_skip_auto_hide,
  );
  assign('cashback_allowed', row.cashback_allowed);
  assign('consecutive_mint_failures', num(row.consecutive_mint_failures));
  assign('mint_circuit_last_failure_at', dt(row.mint_circuit_last_failure_at));
  assign('mint_circuit_updated_at', dt(row.mint_circuit_updated_at));
  assign('affiliate_network_id', row.affiliate_network_id);
  assign('deeplink_store_id', row.deeplink_store_id);
  assign('status', row.status);
  assign('reviewed_by', row.reviewed_by);
  assign('reviewed_at', dt(row.reviewed_at));
  assign('rejection_reason', row.rejection_reason);
  assign('ops_alerted_at', dt(row.ops_alerted_at));
  assign('brand_id', row.brand_id);
  assign('is_global', row.is_global);
  assign('is_platform', row.is_platform);
  assign('default_country', row.default_country);
  assign('policy_category_id', row.policy_category_id);
  assign('custom_terms', row.custom_terms);
  assign('note_to_user', row.note_to_user);
  assign('app_deeplink', row.app_deeplink);
  assign('offer_display_tags', jsn(row.offer_display_tags));
  assign('createdAt', dt(row.created_at));
  assign('updatedAt', dt(row.updated_at));

  for (const [k, v] of Object.entries(extra)) {
    if (RESERVED_OFFER_EXTRA_KEYS.has(k)) continue;
    out[k] = reviveDatesKeepEmpty(v);
  }
  return out;
}

function reviveDatesKeepEmpty(value: unknown): unknown {
  return reviveNestedDates(value);
}

function isPlainEmptyObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    Object.keys(value).length === 0
  );
}

/**
 * Mirrors Mongoose `Offer.hydrate(stored).toObject({ minimize })`:
 * fills schema defaults for absent fields, casts typed paths, and strips
 * empty plain objects when `minimize` is `true`.
 */
export function hydrateOfferRow(
  stored: Record<string, unknown>,
  options: { minimize: boolean },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (value === undefined) continue;
    if (value === null) {
      out[key] = null;
      continue;
    }
    if (OFFER_NUMERIC_FIELDS.has(key)) {
      out[key] = typeof value === 'number' ? value : Number(value);
    } else if (OFFER_BOOL_FIELDS.has(key)) {
      if (typeof value === 'boolean') out[key] = value;
      else if (value === 'true' || value === 1) out[key] = true;
      else if (value === 'false' || value === 0) out[key] = false;
      else out[key] = Boolean(value);
    } else if (OFFER_STRING_FIELDS.has(key)) {
      out[key] = typeof value === 'string' ? value : String(value);
    } else if (OFFER_DATE_FIELDS.has(key)) {
      out[key] = value instanceof Date ? value : new Date(String(value));
    } else {
      out[key] = value;
    }
  }

  for (const [key, def] of Object.entries(OFFER_SCHEMA_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = Array.isArray(def) ? [...def] : def;
    }
  }
  for (const key of OFFER_ARRAY_DEFAULTS) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = [];
    }
  }

  if (options.minimize) {
    for (const key of [
      'offer_display_tags',
      'partner_currency_held',
      'logo_asset',
      'banner_asset',
    ]) {
      if (isPlainEmptyObject(out[key])) {
        delete out[key];
      }
    }
  }
  return out;
}

export function pickOfferFields(
  row: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row._id };
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(row, field)) {
      out[field] = row[field];
    }
  }
  return out;
}

export function postgresTokenExecutor(tx: TransactionToken): PgQueryExecutor {
  return postgresExecutorOf(tx);
}

export function postgresTokenDuplicate(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  try {
    pgDirectExecutorOf(tx);
    return pgDirectDuplicateIn(tx, cause);
  } catch (err) {
    if (err instanceof DuplicateKeyError) return err;
    return postgresDuplicateIn(tx, cause);
  }
}

export function buildOfferExtraUpdateExpr(params: {
  nullAdded: readonly string[];
  nullRemoved: readonly string[];
  clearSourceNull?: boolean;
  setSourceNull?: boolean;
  rawRemoveKeys?: readonly string[];
}): PgSqlFragment {
  let expr = pgSql`COALESCE(extra, '{}'::jsonb)`;
  if (params.setSourceNull) {
    expr = pgSql`jsonb_set(${expr}, '{_pg_source_is_null}', 'true'::jsonb, true)`;
  } else if (params.clearSourceNull) {
    expr = pgSql`(${expr} - '_pg_source_is_null')`;
  }

  if (params.nullAdded.length > 0 || params.nullRemoved.length > 0) {
    const added = [...params.nullAdded];
    const removed = [...params.nullRemoved];
    expr = pgSql`jsonb_set(
      ${expr},
      '{_pg_null_fields}',
      (
        SELECT COALESCE(jsonb_agg(DISTINCT s.elem), '[]'::jsonb)
        FROM (
          SELECT t.elem
          FROM jsonb_array_elements_text(COALESCE(${expr}->'_pg_null_fields', '[]'::jsonb)) AS t(elem)
          WHERE NOT (t.elem = ANY(${removed}::text[]))
          UNION ALL
          SELECT u.elem
          FROM unnest(${added}::text[]) AS u(elem)
        ) s
        WHERE s.elem IS NOT NULL
      ),
      true
    )`;
    expr = pgSql`CASE
      WHEN jsonb_array_length(COALESCE((${expr})->'_pg_null_fields', '[]'::jsonb)) = 0
        THEN (${expr}) - '_pg_null_fields'
      ELSE ${expr}
    END`;
  }

  if (params.rawRemoveKeys && params.rawRemoveKeys.length > 0) {
    const rawRemoves = [...params.rawRemoveKeys];
    expr = pgSql`CASE
      WHEN (${expr}) ? '_pg_raw_overrides'
        THEN CASE
          WHEN (((${expr})->'_pg_raw_overrides') - ${rawRemoves}::text[]) = '{}'::jsonb
            THEN (${expr}) - '_pg_raw_overrides'
          ELSE jsonb_set(${expr}, '{_pg_raw_overrides}', ((${expr})->'_pg_raw_overrides') - ${rawRemoves}::text[], true)
        END
      ELSE ${expr}
    END`;
  }

  return pgSql`NULLIF(${expr}, '{}'::jsonb)`;
}
