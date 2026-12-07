import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { type NewOfferFields, type StoredOfferRow } from './offer-create.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

export type OfferFieldKind =
  | 'text'
  | 'text_array'
  | 'bool'
  | 'int'
  | 'bigint'
  | 'decimal'
  | 'date'
  | 'jsonb'
  | 'objectid';

const OFFER_FIELD_SPECS: Readonly<Record<string, OfferFieldKind>> = {
  offer_id: 'bigint',
  merchant_id: 'bigint',
  offer_name: 'text',
  description: 'text',
  preview_url: 'text',
  merchant_domains: 'text_array',
  shop_now_url: 'text',
  allows_deep_linking: 'bool',
  is_require_approval: 'int',
  currency: 'text',
  cap_currency: 'text',
  logo: 'text',
  logo_asset: 'jsonb',
  lookup_value: 'text',
  validation_terms: 'decimal',
  payment_terms: 'decimal',
  tracking_period_mode: 'text',
  tracking_mode: 'text',
  confirm_mode: 'text',
  tracking_days: 'decimal',
  confirm_days: 'decimal',
  flow_type: 'text',
  tracking_subtitle: 'text',
  confirm_subtitle: 'text',
  datetime_updated: 'date',
  datetime_created: 'date',
  marketplace_store_offer: 'bool',
  categories: 'text',
  categories_normalized: 'text',
  countries: 'text',
  countries_iso: 'jsonb',
  commissions: 'jsonb',
  special_commissions: 'jsonb',
  tracking_link: 'text',
  provider_offer_id: 'bigint',
  provider_merchant_id: 'bigint',
  manual_policy_reserved_by_offer_id: 'bigint',
  commission_tracking: 'text',
  tracking_type: 'text',
  directory_page: 'text',
  logo_desktop: 'text',
  logo_mobile: 'text',
  offer_name_display: 'text',
  brand_color: 'text',
  banner: 'text',
  banner_asset: 'jsonb',
  logo_circle: 'text',
  disabled: 'bool',
  commission_store: 'decimal',
  fee_mode: 'text',
  competitor_rates: 'jsonb',
  max_cap: 'decimal',
  banner_mobile: 'text',
  type: 'text',
  extra_store: 'bool',
  extra_store_sort: 'int',
  extra_point: 'decimal',
  product_type: 'jsonb',
  all_product_types: 'bool',
  upsize_start_date: 'text',
  upsize_end_date: 'text',
  upsize_start_time: 'text',
  upsize_end_time: 'text',
  upsize_special_commission: 'decimal',
  upsize_max_cap: 'decimal',
  partner_currency_held: 'jsonb',
  upsize_all_product_types: 'bool',
  upsize_product_types: 'jsonb',
  source: 'text',
  sync_mode: 'text',
  provider_external_id: 'text',
  partner_display_name: 'text',
  partner_description: 'text',
  partner_availability: 'text',
  partner_last_synced_at: 'date',
  partner_last_sync_state: 'text',
  partner_last_sync_error: 'text',
  partner_hidden_reason: 'text',
  partner_hidden_at: 'date',
  partner_hidden_by_type: 'text',
  partner_hidden_by_id: 'text',
  partner_hidden_by_label: 'text',
  partner_hidden_was_live: 'bool',
  tracking_hop_class: 'text',
  tracking_hop_probed_at: 'date',
  tracking_hop_status: 'int',
  tracking_hop_host: 'text',
  tracking_hop_error: 'text',
  tracking_hop_remap_previous_offer_id: 'bigint',
  tracking_hop_remap_next_offer_id: 'bigint',
  tracking_relinked_at: 'date',
  tracking_relink_from_offer_id: 'bigint',
  tracking_relink_to_offer_id: 'bigint',
  tracking_liveness_applied_by_type: 'text',
  tracking_liveness_applied_by_id: 'text',
  tracking_liveness_applied_by_label: 'text',
  tracking_liveness_applied_at: 'date',
  tracking_liveness_unhide_override_reason: 'text',
  tracking_liveness_skip_auto_hide: 'bool',
  cashback_allowed: 'bool',
  consecutive_mint_failures: 'int',
  mint_circuit_last_failure_at: 'date',
  mint_circuit_updated_at: 'date',
  affiliate_network_id: 'text',
  deeplink_store_id: 'text',
  status: 'text',
  reviewed_by: 'text',
  reviewed_at: 'date',
  rejection_reason: 'text',
  ops_alerted_at: 'date',
  brand_id: 'objectid',
  is_global: 'bool',
  is_platform: 'bool',
  default_country: 'text',
  policy_category_id: 'text',
  custom_terms: 'text',
  note_to_user: 'text',
  app_deeplink: 'text',
  offer_display_tags: 'jsonb',
};

const SCHEMA_DEFAULTS: Readonly<Record<string, unknown>> = {
  merchant_domains: [],
  is_require_approval: 0,
  tracking_period_mode: 'auto',
  flow_type: 'three_step',
  marketplace_store_offer: false,
  countries_iso: [],
  commissions: [],
  special_commissions: [],
  extra_point: 1,
  product_type: [],
  upsize_start_date: null,
  upsize_end_date: null,
  upsize_start_time: null,
  upsize_end_time: null,
  upsize_special_commission: null,
  upsize_max_cap: null,
  partner_availability: 'unknown',
  partner_last_sync_state: 'never',
  affiliate_network_id: null,
  deeplink_store_id: null,
  status: 'approved',
  is_global: false,
  is_platform: false,
  competitor_rates: [],
};

export const OFFER_SELECT_COLUMNS = pgRaw(
  [
    'id',
    ...Object.entries(OFFER_FIELD_SPECS).map(([col, kind]) =>
      kind === 'date'
        ? `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`
        : col === 'type'
          ? '"type"'
          : col,
    ),
    'stored_null_keys',
    'version',
    `to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`,
    `to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at`,
  ].join(', '),
);

function cloneDefault(value: unknown): unknown {
  return Array.isArray(value) ? [...value] : value;
}

function asIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid Date value: ${String(value)}`);
  }
  return parsed.toISOString();
}

export function asOfferHexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Invalid ObjectId: ${String(value)}`);
}

function toSqlParam(kind: OfferFieldKind, value: unknown): PgSqlFragment {
  if (kind === 'text_array') {
    return pgSql`${Array.isArray(value) ? value.map(String) : []}::text[]`;
  }
  if (kind === 'bool') return pgSql`${Boolean(value)}`;
  if (kind === 'int') return pgSql`${Math.trunc(Number(value))}::integer`;
  if (kind === 'bigint') {
    return pgSql`${String(Math.trunc(Number(value)))}::bigint`;
  }
  if (kind === 'decimal') return pgSql`${String(value)}::numeric`;
  if (kind === 'date') return pgSql`${asIsoDate(value)}::timestamptz`;
  if (kind === 'jsonb') return pgSql`${JSON.stringify(value)}::jsonb`;
  if (kind === 'objectid') return pgSql`${asOfferHexId(value)}`;
  return pgSql`${String(value)}`;
}

export function buildOfferInsertSqlParts(
  fields: NewOfferFields,
  id: string,
  nowIso: string,
): { columns: PgSqlFragment[]; params: PgSqlFragment[] } {
  const merged: Record<string, unknown> = { ...SCHEMA_DEFAULTS };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Object.prototype.hasOwnProperty.call(OFFER_FIELD_SPECS, key)) {
      merged[key] = value;
    }
  }

  const columns: PgSqlFragment[] = [pgSql`${pgRaw('id')}`];
  const params: PgSqlFragment[] = [pgSql`${id}`];
  const nullKeys: string[] = [];

  for (const [key, value] of Object.entries(merged)) {
    const kind = OFFER_FIELD_SPECS[key];
    if (!kind) continue;
    if (value === null) {
      nullKeys.push(key);
      continue;
    }
    columns.push(pgSql`${pgRaw(key === 'type' ? '"type"' : key)}`);
    params.push(toSqlParam(kind, value));
  }

  columns.push(
    pgSql`${pgRaw('stored_null_keys')}`,
    pgSql`${pgRaw('version')}`,
    pgSql`${pgRaw('created_at')}`,
    pgSql`${pgRaw('updated_at')}`,
  );
  params.push(
    pgSql`${nullKeys.length > 0 ? nullKeys : null}::text[]`,
    pgSql`0`,
    pgSql`${nowIso}::timestamptz`,
    pgSql`${nowIso}::timestamptz`,
  );

  return { columns, params };
}

export function decodeOfferRow(
  raw: Record<string, unknown>,
  fillDefaults: boolean,
): StoredOfferRow {
  const row: Record<string, unknown> = { _id: raw.id };
  const nullKeys = new Set(
    Array.isArray(raw.stored_null_keys)
      ? (raw.stored_null_keys as string[])
      : [],
  );

  for (const [key, kind] of Object.entries(OFFER_FIELD_SPECS)) {
    const val = raw[key];
    if (val === null || val === undefined) {
      if (nullKeys.has(key)) {
        row[key] = null;
      } else if (
        fillDefaults &&
        Object.prototype.hasOwnProperty.call(SCHEMA_DEFAULTS, key)
      ) {
        row[key] = cloneDefault(SCHEMA_DEFAULTS[key]);
      }
      continue;
    }
    if (kind === 'int' || kind === 'bigint' || kind === 'decimal') {
      row[key] = typeof val === 'number' ? val : Number(val);
    } else if (kind === 'date') {
      row[key] = new Date(String(val));
    } else {
      row[key] = val;
    }
  }

  if (raw.created_at !== null && raw.created_at !== undefined) {
    row.createdAt = new Date(String(raw.created_at));
  }
  if (raw.updated_at !== null && raw.updated_at !== undefined) {
    row.updatedAt = new Date(String(raw.updated_at));
  }
  if (raw.version !== null && raw.version !== undefined) {
    row.__v = Number(raw.version);
  }
  return row as StoredOfferRow;
}
