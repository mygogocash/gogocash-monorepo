import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';

import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { resolveMemberRateFeePercent } from 'src/offer/member-rate-rule';
import { isProgramManualFeeEnabled } from 'src/offer/program-fee-mode';

import {
  InvolveCatalogueSyncPort,
  type CatalogueProgrammeRow,
  type CatalogueSyncUpdate,
  type ImportedOfferInsert,
  type ProjectedProgrammeRow,
} from './involve-catalogue-sync.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const ISO_DATE_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

export type CatalogueOfferSqlRow = {
  id: string;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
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
  validation_terms_kind: string | null;
  validation_terms_raw: unknown;
  payment_terms: string | number | null;
  payment_terms_kind: string | null;
  payment_terms_raw: unknown;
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
  countries_kind: string | null;
  countries_raw: unknown;
  countries_iso: unknown;
  commissions: unknown;
  special_commissions: unknown;
  tracking_link: string | null;
  provider_offer_id: string | number | null;
  provider_offer_id_kind: string | null;
  provider_offer_id_raw: unknown;
  provider_merchant_id: string | number | null;
  provider_merchant_id_kind: string | null;
  provider_merchant_id_raw: unknown;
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
  disabled_text: string | null;
  commission_store: string | number | null;
  commission_store_kind: string | null;
  commission_store_raw: unknown;
  fee_mode: string | null;
  competitor_rates: unknown;
  max_cap: string | number | null;
  max_cap_kind: string | null;
  max_cap_raw: unknown;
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
  upsize_special_commission_kind: string | null;
  upsize_special_commission_raw: unknown;
  upsize_max_cap: string | number | null;
  upsize_max_cap_kind: string | null;
  upsize_max_cap_raw: unknown;
  partner_currency_held: unknown;
  upsize_all_product_types: boolean | null;
  upsize_product_types: unknown;
  source: string | null;
  source_kind: string | null;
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
  brand_id_kind: string | null;
  brand_id_raw: unknown;
  is_global: boolean | null;
  is_platform: boolean | null;
  default_country: string | null;
  policy_category_id: string | null;
  custom_terms: string | null;
  note_to_user: string | null;
  app_deeplink: string | null;
  offer_display_tags: unknown;
  stored_null_keys: string[] | null;
  extra: unknown;
};

export const CATALOGUE_OFFER_SELECT_SQL = pgRaw(`
  id, offer_id, offer_id_kind, offer_id_raw, merchant_id, offer_name, description,
  preview_url, merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
  currency, cap_currency, logo, logo_asset, lookup_value,
  validation_terms, validation_terms_kind, validation_terms_raw,
  payment_terms, payment_terms_kind, payment_terms_raw,
  tracking_period_mode, tracking_mode, confirm_mode, tracking_days, confirm_days,
  flow_type, tracking_subtitle, confirm_subtitle,
  ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
  marketplace_store_offer, categories, categories_normalized,
  countries, countries_kind, countries_raw, countries_iso,
  commissions, special_commissions, tracking_link,
  provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
  provider_merchant_id, provider_merchant_id_kind, provider_merchant_id_raw,
  manual_policy_reserved_by_offer_id, commission_tracking, tracking_type,
  directory_page, logo_desktop, logo_mobile, offer_name_display, brand_color,
  banner, banner_asset, logo_circle, disabled, disabled_text,
  commission_store, commission_store_kind, commission_store_raw,
  fee_mode, competitor_rates, max_cap, max_cap_kind, max_cap_raw,
  banner_mobile, type, extra_store, extra_store_sort, extra_point,
  product_type, all_product_types, upsize_start_date, upsize_end_date,
  upsize_start_time, upsize_end_time,
  upsize_special_commission, upsize_special_commission_kind, upsize_special_commission_raw,
  upsize_max_cap, upsize_max_cap_kind, upsize_max_cap_raw,
  partner_currency_held, upsize_all_product_types, upsize_product_types,
  source, source_kind, sync_mode, provider_external_id,
  partner_display_name, partner_description, partner_availability,
  ${utcCol('partner_last_synced_at')}, partner_last_sync_state, partner_last_sync_error,
  partner_hidden_reason, ${utcCol('partner_hidden_at')},
  partner_hidden_by_type, partner_hidden_by_id, partner_hidden_by_label,
  partner_hidden_was_live, tracking_hop_class, ${utcCol('tracking_hop_probed_at')},
  tracking_hop_status, tracking_hop_host, tracking_hop_error,
  tracking_hop_remap_previous_offer_id, tracking_hop_remap_next_offer_id,
  ${utcCol('tracking_relinked_at')},
  tracking_relink_from_offer_id, tracking_relink_to_offer_id,
  tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
  tracking_liveness_applied_by_label, ${utcCol('tracking_liveness_applied_at')},
  tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
  cashback_allowed, consecutive_mint_failures,
  ${utcCol('mint_circuit_last_failure_at')}, ${utcCol('mint_circuit_updated_at')},
  affiliate_network_id, deeplink_store_id, status, reviewed_by,
  ${utcCol('reviewed_at')}, rejection_reason, ${utcCol('ops_alerted_at')},
  brand_id, brand_id_kind, brand_id_raw, is_global, is_platform,
  default_country, policy_category_id, custom_terms, note_to_user,
  app_deeplink, offer_display_tags, stored_null_keys, extra
`);

type FeeRateSqlRow = {
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
};

type OfferColumnType =
  | 'bigint'
  | 'int'
  | 'decimal'
  | 'text'
  | 'bool'
  | 'date'
  | 'jsonb'
  | 'text_array';

const PLAIN_COLUMN_TYPES: Record<string, OfferColumnType> = {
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
  countries_iso: 'jsonb',
  commissions: 'jsonb',
  special_commissions: 'jsonb',
  tracking_link: 'text',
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
  fee_mode: 'text',
  competitor_rates: 'jsonb',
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
  partner_currency_held: 'jsonb',
  upsize_all_product_types: 'bool',
  upsize_product_types: 'jsonb',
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
  is_global: 'bool',
  is_platform: 'bool',
  default_country: 'text',
  policy_category_id: 'text',
  custom_terms: 'text',
  note_to_user: 'text',
  app_deeplink: 'text',
  offer_display_tags: 'jsonb',
};

const BIGINT_MARKER_FIELDS = [
  'offer_id',
  'provider_offer_id',
  'provider_merchant_id',
] as const;

const DECIMAL_MARKER_FIELDS = [
  'validation_terms',
  'payment_terms',
  'commission_store',
  'max_cap',
  'upsize_special_commission',
  'upsize_max_cap',
] as const;

const DATE_MARKER_TAG = '__pgDate';

function encodeExtraValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { [DATE_MARKER_TAG]: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => encodeExtraValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = encodeExtraValue(v);
    }
    return out;
  }
  return value;
}

function decodeExtraValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => decodeExtraValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === DATE_MARKER_TAG) {
      return new Date(String(record[DATE_MARKER_TAG]));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = decodeExtraValue(v);
    }
    return out;
  }
  if (typeof value === 'string' && ISO_DATE_TEXT.test(value)) {
    return new Date(value);
  }
  return value;
}

function encodeRawMarker(value: unknown): string {
  return JSON.stringify(encodeExtraValue(value));
}

function decodeRawMarker(raw: unknown): unknown {
  return decodeExtraValue(raw);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function asIsoParam(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime()) && ISO_DATE_TEXT.test(value)) {
      return parsed.toISOString();
    }
  }
  return null;
}

function normalizeOfferIdHex(rowId: unknown): string {
  if (
    rowId !== null &&
    typeof rowId === 'object' &&
    typeof (rowId as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (rowId as { toHexString: () => string }).toHexString().toLowerCase();
  }
  return String(rowId).toLowerCase();
}

/**
 * Reconstructs a plain offer document from a PostgreSQL {@link CatalogueOfferSqlRow},
 * keeping absent fields omitted, stored-null fields as explicit `null`, and
 * non-canonical scalar shapes intact.
 */
export function mapOfferSqlRowToDoc(
  row: CatalogueOfferSqlRow,
): Record<string, unknown> {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  const assignPlain = (key: string, value: unknown): void => {
    if (value !== null && value !== undefined) {
      out[key] = value;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  for (const field of BIGINT_MARKER_FIELDS) {
    const kind = row[`${field}_kind`];
    const raw = row[`${field}_raw`];
    const typed = row[field];
    if (kind === 'null') {
      out[field] = null;
    } else if (kind === 'raw') {
      out[field] = decodeRawMarker(raw);
    } else if (typed !== null && typed !== undefined) {
      out[field] = Number(typed);
    } else if (nullKeys.has(field)) {
      out[field] = null;
    }
  }

  for (const field of DECIMAL_MARKER_FIELDS) {
    const kind = row[`${field}_kind`];
    const raw = row[`${field}_raw`];
    const typed = row[field];
    if (kind === 'null') {
      out[field] = null;
    } else if (kind === 'raw') {
      out[field] = decodeRawMarker(raw);
    } else if (typed !== null && typed !== undefined) {
      out[field] = Number(typed);
    } else if (nullKeys.has(field)) {
      out[field] = null;
    }
  }

  if (row.countries_kind === 'null') {
    out.countries = null;
  } else if (row.countries_kind === 'raw') {
    out.countries = decodeRawMarker(row.countries_raw);
  } else {
    assignPlain('countries', row.countries);
  }

  if (row.brand_id_kind === 'null') {
    out.brand_id = null;
  } else if (row.brand_id_kind === 'raw') {
    out.brand_id = decodeRawMarker(row.brand_id_raw);
  } else {
    assignPlain('brand_id', row.brand_id);
  }

  if (row.source_kind === 'null') {
    out.source = null;
  } else {
    assignPlain('source', row.source);
  }

  if (row.disabled_text !== null) {
    out.disabled = row.disabled_text;
  } else {
    assignPlain('disabled', row.disabled);
  }

  for (const [col, colType] of Object.entries(PLAIN_COLUMN_TYPES)) {
    const rawVal = (row as Record<string, unknown>)[col];
    if (rawVal === null || rawVal === undefined) {
      if (nullKeys.has(col)) out[col] = null;
      continue;
    }
    if (colType === 'bigint' || colType === 'int' || colType === 'decimal') {
      out[col] = Number(rawVal);
    } else if (colType === 'date') {
      out[col] = new Date(String(rawVal));
    } else if (colType === 'jsonb') {
      out[col] = decodeExtraValue(rawVal);
    } else {
      out[col] = rawVal;
    }
  }

  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = decodeExtraValue(v);
    }
  }

  return out;
}

type BuiltOfferColumns = {
  columns: Record<string, { sqlType?: string; value: unknown }>;
  storedNullKeys: string[];
  extra: Record<string, unknown>;
};

function encodeMarkerColumn(
  columns: BuiltOfferColumns['columns'],
  nullKeys: string[],
  field: string,
  value: unknown,
  sqlType: 'bigint' | 'numeric',
  isValidTyped: (v: unknown) => v is number,
): void {
  if (value === undefined) {
    columns[field] = { sqlType, value: null };
    columns[`${field}_kind`] = { value: null };
    columns[`${field}_raw`] = { sqlType: 'jsonb', value: null };
    return;
  }
  if (value === null) {
    columns[field] = { sqlType, value: null };
    columns[`${field}_kind`] = { value: 'null' };
    columns[`${field}_raw`] = { sqlType: 'jsonb', value: null };
    nullKeys.push(field);
    return;
  }
  if (isValidTyped(value)) {
    columns[field] = {
      sqlType,
      value: sqlType === 'numeric' ? String(value) : value,
    };
    columns[`${field}_kind`] = { value: 'number' };
    columns[`${field}_raw`] = { sqlType: 'jsonb', value: null };
    return;
  }
  columns[field] = { sqlType, value: null };
  columns[`${field}_kind`] = { value: 'raw' };
  columns[`${field}_raw`] = { sqlType: 'jsonb', value: encodeRawMarker(value) };
}

function encodePlainColumn(
  columns: BuiltOfferColumns['columns'],
  nullKeys: string[],
  extra: Record<string, unknown>,
  col: string,
  colType: OfferColumnType,
  value: unknown,
): void {
  if (value === undefined) {
    columns[col] = {
      sqlType:
        colType === 'date'
          ? 'timestamptz'
          : colType === 'decimal'
            ? 'numeric'
            : colType === 'bigint'
              ? 'bigint'
              : colType === 'int'
                ? 'integer'
                : colType === 'jsonb'
                  ? 'jsonb'
                  : colType === 'text_array'
                    ? 'text[]'
                    : undefined,
      value: null,
    };
    return;
  }
  if (value === null) {
    nullKeys.push(col);
    encodePlainColumn(columns, nullKeys, extra, col, colType, undefined);
    return;
  }
  switch (colType) {
    case 'bigint':
      if (typeof value === 'number' && Number.isSafeInteger(value)) {
        columns[col] = { sqlType: 'bigint', value };
      } else {
        columns[col] = { sqlType: 'bigint', value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'int':
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= -2_147_483_648 &&
        value <= 2_147_483_647
      ) {
        columns[col] = { sqlType: 'integer', value };
      } else {
        columns[col] = { sqlType: 'integer', value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'decimal':
      if (typeof value === 'number' && Number.isFinite(value)) {
        columns[col] = { sqlType: 'numeric', value: String(value) };
      } else {
        columns[col] = { sqlType: 'numeric', value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'bool':
      if (typeof value === 'boolean') {
        columns[col] = { value };
      } else {
        columns[col] = { value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'text':
      if (typeof value === 'string') {
        columns[col] = { value };
      } else {
        columns[col] = { value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'date': {
      const iso = asIsoParam(value);
      if (iso !== null) {
        columns[col] = { sqlType: 'timestamptz', value: iso };
      } else {
        columns[col] = { sqlType: 'timestamptz', value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    }
    case 'text_array':
      if (isStringArray(value)) {
        columns[col] = { sqlType: 'text[]', value };
      } else {
        columns[col] = { sqlType: 'text[]', value: null };
        extra[col] = encodeExtraValue(value);
      }
      return;
    case 'jsonb':
      columns[col] = {
        sqlType: 'jsonb',
        value: JSON.stringify(encodeExtraValue(value)),
      };
      return;
  }
}

function buildOfferColumnsFromDoc(
  doc: Readonly<Record<string, unknown>>,
): BuiltOfferColumns {
  const columns: BuiltOfferColumns['columns'] = {};
  const nullKeys: string[] = [];
  const extra: Record<string, unknown> = {};

  for (const field of BIGINT_MARKER_FIELDS) {
    encodeMarkerColumn(
      columns,
      nullKeys,
      field,
      doc[field],
      'bigint',
      (v): v is number => typeof v === 'number' && Number.isSafeInteger(v),
    );
  }

  for (const field of DECIMAL_MARKER_FIELDS) {
    encodeMarkerColumn(
      columns,
      nullKeys,
      field,
      doc[field],
      'numeric',
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    );
  }

  const countries = doc.countries;
  if (countries === undefined) {
    columns.countries = { value: null };
    columns.countries_kind = { value: null };
    columns.countries_raw = { sqlType: 'jsonb', value: null };
  } else if (countries === null) {
    columns.countries = { value: null };
    columns.countries_kind = { value: 'null' };
    columns.countries_raw = { sqlType: 'jsonb', value: null };
    nullKeys.push('countries');
  } else if (typeof countries === 'string') {
    columns.countries = { value: countries };
    columns.countries_kind = { value: 'string' };
    columns.countries_raw = { sqlType: 'jsonb', value: null };
  } else {
    columns.countries = { value: null };
    columns.countries_kind = { value: 'raw' };
    columns.countries_raw = {
      sqlType: 'jsonb',
      value: encodeRawMarker(countries),
    };
  }

  const brandId = doc.brand_id;
  if (brandId === undefined) {
    columns.brand_id = { value: null };
    columns.brand_id_kind = { value: null };
    columns.brand_id_raw = { sqlType: 'jsonb', value: null };
  } else if (brandId === null) {
    columns.brand_id = { value: null };
    columns.brand_id_kind = { value: 'null' };
    columns.brand_id_raw = { sqlType: 'jsonb', value: null };
    nullKeys.push('brand_id');
  } else if (typeof brandId === 'string' && OBJECT_ID_HEX.test(brandId)) {
    columns.brand_id = { value: brandId.toLowerCase() };
    columns.brand_id_kind = { value: 'objectid' };
    columns.brand_id_raw = { sqlType: 'jsonb', value: null };
  } else {
    columns.brand_id = { value: null };
    columns.brand_id_kind = { value: 'raw' };
    columns.brand_id_raw = {
      sqlType: 'jsonb',
      value: encodeRawMarker(brandId),
    };
  }

  const source = doc.source;
  if (source === undefined) {
    columns.source = { value: null };
    columns.source_kind = { value: null };
  } else if (source === null) {
    columns.source = { value: null };
    columns.source_kind = { value: 'null' };
    nullKeys.push('source');
  } else if (typeof source === 'string') {
    columns.source = { value: source };
    columns.source_kind = { value: 'string' };
  } else {
    columns.source = { value: null };
    columns.source_kind = { value: 'raw' };
    extra.source = encodeExtraValue(source);
  }

  const disabled = doc.disabled;
  if (disabled === undefined) {
    columns.disabled = { value: null };
    columns.disabled_text = { value: null };
  } else if (disabled === null) {
    columns.disabled = { value: null };
    columns.disabled_text = { value: null };
    nullKeys.push('disabled');
  } else if (typeof disabled === 'boolean') {
    columns.disabled = { value: disabled };
    columns.disabled_text = { value: null };
  } else if (typeof disabled === 'string') {
    columns.disabled = { value: null };
    columns.disabled_text = { value: disabled };
  } else {
    columns.disabled = { value: null };
    columns.disabled_text = { value: null };
    extra.disabled = encodeExtraValue(disabled);
  }

  for (const [col, colType] of Object.entries(PLAIN_COLUMN_TYPES)) {
    encodePlainColumn(columns, nullKeys, extra, col, colType, doc[col]);
  }

  const knownKeys = new Set<string>([
    '_id',
    'id',
    'countries',
    'brand_id',
    'source',
    'disabled',
    'createdAt',
    'updatedAt',
    ...BIGINT_MARKER_FIELDS,
    ...DECIMAL_MARKER_FIELDS,
    ...Object.keys(PLAIN_COLUMN_TYPES),
  ]);

  for (const [key, value] of Object.entries(doc)) {
    if (knownKeys.has(key) || value === undefined) continue;
    if (value === null) {
      nullKeys.push(key);
    } else {
      extra[key] = encodeExtraValue(value);
    }
  }

  return { columns, storedNullKeys: nullKeys, extra };
}

function columnParam(spec: {
  sqlType?: string;
  value: unknown;
}): PgSqlFragment {
  if (!spec.sqlType) return pgSql`${spec.value}`;
  return pgSql`${spec.value}::${pgRaw(spec.sqlType)}`;
}

/**
 * Inserts an offer document into `offers` using `0033` + `0055` + `0056` columns
 * and exact presence/null/raw fidelity. Shared by {@link PostgresInvolveCatalogueSyncAdapter}
 * and its PostgreSQL contract test harness.
 */
export async function insertOfferDocumentSql(
  executor: PgQueryExecutor,
  offersTable: PgRawSql,
  idHex: string,
  doc: Readonly<Record<string, unknown>>,
): Promise<void> {
  const built = buildOfferColumnsFromDoc(doc);
  const colNames = [
    'id',
    ...Object.keys(built.columns),
    'stored_null_keys',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${idHex.toLowerCase()}`,
    ...Object.values(built.columns).map(columnParam),
    pgSql`${built.storedNullKeys.length > 0 ? built.storedNullKeys : null}::text[]`,
    pgSql`${Object.keys(built.extra).length > 0 ? JSON.stringify(built.extra) : null}::jsonb`,
  ];

  await executor.execute(
    pgSql`INSERT INTO ${offersTable} (${pgRaw(colNames.join(', '))})
          VALUES (${pgJoin(values, ', ')})`,
  );
}

async function updateOfferDocumentSql(
  executor: PgQueryExecutor,
  offersTable: PgRawSql,
  idHex: string,
  doc: Readonly<Record<string, unknown>>,
): Promise<void> {
  const built = buildOfferColumnsFromDoc(doc);
  const assignments: PgSqlFragment[] = [
    ...Object.entries(built.columns).map(
      ([col, spec]) => pgSql`${pgRaw(col)} = ${columnParam(spec)}`,
    ),
    pgSql`stored_null_keys = ${built.storedNullKeys.length > 0 ? built.storedNullKeys : null}::text[]`,
    pgSql`extra = ${Object.keys(built.extra).length > 0 ? JSON.stringify(built.extra) : null}::jsonb`,
  ];

  await executor.execute(
    pgSql`UPDATE ${offersTable}
          SET ${pgJoin(assignments, ', ')}
          WHERE id = ${idHex.toLowerCase()}`,
  );
}

function projectSelectedFields(
  doc: Record<string, unknown>,
  select: string,
): ProjectedProgrammeRow {
  const tokens = select
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  const excluded = new Set<string>();
  const included: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('-')) {
      excluded.add(token.slice(1));
    } else if (token.startsWith('+')) {
      included.push(token.slice(1));
    } else {
      included.push(token);
    }
  }

  const out: Record<string, unknown> = {};
  if (included.length === 0) {
    for (const [k, v] of Object.entries(doc)) {
      if (!excluded.has(k)) out[k] = v;
    }
    return out;
  }

  if (
    !excluded.has('_id') &&
    Object.prototype.hasOwnProperty.call(doc, '_id')
  ) {
    out._id = doc._id;
  }
  for (const field of included) {
    if (field === '_id' || excluded.has(field)) continue;
    if (Object.prototype.hasOwnProperty.call(doc, field)) {
      out[field] = doc[field];
    }
  }
  return out;
}

function pickFixedFields(
  doc: Record<string, unknown>,
  fields: readonly string[],
): CatalogueProgrammeRow {
  const out: Record<string, unknown> = { _id: doc._id };
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(doc, field)) {
      out[field] = doc[field];
    }
  }
  return out as CatalogueProgrammeRow;
}

const IMPORTED_FIELDS = [
  'offer_id',
  'status',
  'offer_name_display',
  'offer_name',
  'partner_display_name',
] as const;

const SYNC_CATALOGUE_FIELDS = [
  'offer_id',
  'merchant_id',
  'offer_name',
  'preview_url',
  'tracking_link',
  'provider_offer_id',
  'provider_merchant_id',
  'partner_availability',
] as const;

const TRACKED_LIVE_FIELDS = [
  'offer_id',
  'offer_name',
  'offer_name_display',
  'tracking_link',
] as const;

/**
 * `InvolveCatalogueSyncPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `offers` (`0033` + `0055` + `0056`) and `fee_rates` (`0034` + `0055`).
 */
export class PostgresInvolveCatalogueSyncAdapter extends InvolveCatalogueSyncPort {
  private readonly logger = new Logger(
    PostgresInvolveCatalogueSyncAdapter.name,
  );
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
  }

  private execFor(tx: TransactionToken | null | undefined): PgQueryExecutor {
    return tx ? postgresExecutorOf(tx) : this.db;
  }

  private async applyPatch(
    executor: PgQueryExecutor,
    existing: CatalogueOfferSqlRow,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const merged = mapOfferSqlRowToDoc(existing);
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) merged[key] = value;
    }
    await updateOfferDocumentSql(
      executor,
      this.offersTable,
      existing.id,
      merged,
    );
  }

  async findImportedOffer(
    offerId: number,
  ): Promise<CatalogueProgrammeRow | null> {
    const row = await this.db.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND (offer_id = ${offerId} OR provider_offer_id = ${offerId})
            ORDER BY id ASC
            LIMIT 1`,
    );
    return row
      ? pickFixedFields(mapOfferSqlRowToDoc(row), IMPORTED_FIELDS)
      : null;
  }

  async insertImportedOffer(
    offerId: number,
    fields: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<ImportedOfferInsert> {
    const executor = this.execFor(tx);
    const existing = await executor.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND offer_id = ${offerId}
            ORDER BY id ASC
            LIMIT 1`,
    );
    if (existing) {
      await executor.execute(
        pgSql`UPDATE ${this.offersTable}
              SET updated_at = now()
              WHERE id = ${existing.id}`,
      );
      return 'exists';
    }

    const idHex = randomBytes(12).toString('hex');
    const doc = { ...fields, offer_id: offerId };
    try {
      await insertOfferDocumentSql(executor, this.offersTable, idHex, doc);
      return 'inserted';
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        if (tx) throw postgresDuplicateIn(tx, error);
        return { outcome: 'duplicate', cause: error };
      }
      throw error;
    }
  }

  async listSyncCatalogue(): Promise<CatalogueProgrammeRow[]> {
    const rows = await this.db.query<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))`,
    );
    return rows.map((row) =>
      pickFixedFields(mapOfferSqlRowToDoc(row), SYNC_CATALOGUE_FIELDS),
    );
  }

  async manualFeePercent(): Promise<number | undefined> {
    if (!isProgramManualFeeEnabled()) return undefined;
    try {
      const row = await this.db.queryOne<FeeRateSqlRow>(
        pgSql`SELECT system, system_stored, system_kind, system_raw
              FROM ${this.feeRatesTable}
              ORDER BY row_id ASC
              LIMIT 1`,
      );
      if (!row) return resolveMemberRateFeePercent(undefined);
      let systemVal: unknown;
      if (row.system_kind === 'text') {
        systemVal = row.system_raw;
      } else if (row.system !== null) {
        systemVal = Number(row.system);
      } else if (row.system_stored) {
        systemVal = null;
      }
      return resolveMemberRateFeePercent(systemVal);
    } catch (error) {
      this.logger.error(
        `manual_fee_flag_skipped reason=fee_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return undefined;
    }
  }

  async relinkTrackingIdentity(
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void> {
    const executor = this.execFor(tx);
    const idHex = normalizeOfferIdHex(rowId);
    const existing = await executor.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE id = ${idHex}
            LIMIT 1`,
    );
    if (!existing) return;
    try {
      await this.applyPatch(executor, existing, set);
    } catch (error) {
      if (tx && isPgUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async readClaimedProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null> {
    const executor = this.execFor(tx);
    const row = await executor.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND (offer_id = ${offerId} OR provider_offer_id = ${offerId})
            ORDER BY id ASC
            LIMIT 1`,
    );
    return row ? projectSelectedFields(mapOfferSqlRowToDoc(row), select) : null;
  }

  async writeClaimedProgramme(
    offerId: number,
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void> {
    const executor = this.execFor(tx);
    const idClause =
      rowId == null ? pgSql`` : pgSql` AND id = ${normalizeOfferIdHex(rowId)}`;
    const existing = await executor.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND (offer_id = ${offerId} OR provider_offer_id = ${offerId})
              ${idClause}
            ORDER BY id ASC
            LIMIT 1`,
    );
    if (!existing) return;
    try {
      await this.applyPatch(executor, existing, set);
    } catch (error) {
      if (tx && isPgUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async readRefreshProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null> {
    const executor = this.execFor(tx);
    const row = await executor.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND offer_id = ${offerId}
            ORDER BY id ASC
            LIMIT 1`,
    );
    return row ? projectSelectedFields(mapOfferSqlRowToDoc(row), select) : null;
  }

  async refreshProgramme(
    offerId: number,
    update: CatalogueSyncUpdate,
    insert: boolean,
    tx: TransactionToken | null,
  ): Promise<{ insertedId: string | null }> {
    const executor = this.execFor(tx);
    const existing = await executor.queryOne<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND offer_id = ${offerId}
            ORDER BY id ASC
            LIMIT 1`,
    );
    if (existing) {
      try {
        if (update.$set) {
          await this.applyPatch(executor, existing, update.$set);
        }
        return { insertedId: null };
      } catch (error) {
        if (tx && isPgUniqueViolation(error)) {
          throw postgresDuplicateIn(tx, error);
        }
        throw error;
      }
    }

    if (!insert) return { insertedId: null };

    const idHex = randomBytes(12).toString('hex');
    const doc = {
      ...(update.$setOnInsert ?? {}),
      ...(update.$set ?? {}),
      offer_id: offerId,
    };
    try {
      await insertOfferDocumentSql(executor, this.offersTable, idHex, doc);
      return { insertedId: idHex };
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        if (tx) throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async listTrackedLiveProgrammes(): Promise<CatalogueProgrammeRow[]> {
    const rows = await this.db.query<CatalogueOfferSqlRow>(
      pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND tracking_link IS NOT NULL
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND (cashback_allowed IS NULL OR cashback_allowed IS NOT FALSE)`,
    );
    return rows.map((row) =>
      pickFixedFields(mapOfferSqlRowToDoc(row), TRACKED_LIVE_FIELDS),
    );
  }
}
