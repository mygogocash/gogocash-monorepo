import { Types } from 'mongoose';

import { requireTrimmedString } from 'src/common/mongo-query';
import {
  isPgUniqueViolation,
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
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { OfferSource } from 'src/offer/schemas/offer.schema';

import { GototrackActivationDuplicateError } from './gototrack-activation-duplicate.error';
import { GototrackPort, type LeanMerchant } from './gototrack.port';
import type { LiveCatalogOffer } from './public-merchant';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const MERCHANT_COLUMNS = pgRaw(
  `id, merchant_id, brand_id, brand_slug, merchant_name,
   android_packages, domains, offer_id, network_merchant_id,
   cashback_rate, affiliate_network, supported_platforms, enabled,
   confidence_threshold, supply_status, supply_blocker, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const SETTINGS_COLUMNS = pgRaw(
  `id, user_id, user_id_kind,
   enabled, enabled_present,
   usage_stats_enabled, usage_stats_enabled_present,
   notification_listener_enabled, notification_listener_enabled_present,
   screenshot_recovery_enabled, screenshot_recovery_enabled_present,
   background_prompts_enabled, background_prompts_enabled_present,
   extra, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const DETECTION_COLUMNS = pgRaw(
  `id, user_id, detection_method, merchant_id, merchant_name, brand_slug,
   offer_id, network_merchant_id, cashback_rate, confidence_score, matched,
   package_name, url, notification_text, screenshot_job_id,
   ${utcCol('observed_at')}, platform, app_version, recommended_action,
   ${utcCol('expires_at')}, null_fields, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const ACTIVATION_COLUMNS = pgRaw(
  `id, user_id, user_id_kind, detection_event_id, merchant_id,
   offer_id, network_merchant_id, provider_offer_id, provider_offer_id_text,
   provider_merchant_id, catalog_offer_id, catalog_offer_source,
   catalog_max_cap, catalog_currency, catalog_policy_version,
   tracking_days, confirm_days, retention_days, source, deeplink,
   ${utcCol('expires_at')}, expires_at_kind, expires_at_text,
   null_fields, extra, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const SCREENSHOT_COLUMNS = pgRaw(
  `id, user_id, status, upload_url, extracted_text, merchant_id,
   confidence_score, ${utcCol('expires_at')}, version,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const OFFER_COLUMNS = pgRaw(
  `id, offer_id, offer_name, offer_name_display, source, preview_url,
   commission_store, product_type,
   logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile`,
);

type RawMerchantRow = {
  id: string;
  merchant_id: string;
  brand_id: string;
  brand_slug: string;
  merchant_name: string;
  android_packages: string[] | null;
  domains: string[] | null;
  offer_id: number | null;
  network_merchant_id: number | null;
  cashback_rate: string | null;
  affiliate_network: string | null;
  supported_platforms: string[] | null;
  enabled: boolean | null;
  confidence_threshold: string | number | null;
  supply_status: string | null;
  supply_blocker: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawSettingsRow = {
  id: string;
  user_id: string;
  user_id_kind: 'string' | 'objectid';
  enabled: boolean | null;
  enabled_present: boolean;
  usage_stats_enabled: boolean | null;
  usage_stats_enabled_present: boolean;
  notification_listener_enabled: boolean | null;
  notification_listener_enabled_present: boolean;
  screenshot_recovery_enabled: boolean | null;
  screenshot_recovery_enabled_present: boolean;
  background_prompts_enabled: boolean | null;
  background_prompts_enabled_present: boolean;
  extra: unknown;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawDetectionRow = {
  id: string;
  user_id: string;
  detection_method: string;
  merchant_id: string | null;
  merchant_name: string | null;
  brand_slug: string | null;
  offer_id: number | null;
  network_merchant_id: number | null;
  cashback_rate: string | null;
  confidence_score: string | number | null;
  matched: boolean | null;
  package_name: string | null;
  url: string | null;
  notification_text: string | null;
  screenshot_job_id: string | null;
  observed_at: string | null;
  platform: string | null;
  app_version: string | null;
  recommended_action: string;
  expires_at: string | null;
  null_fields: string[] | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawActivationRow = {
  id: string;
  user_id: string | null;
  user_id_kind: 'string' | 'objectid' | null;
  detection_event_id: string | null;
  merchant_id: string | null;
  offer_id: number | null;
  network_merchant_id: number | null;
  provider_offer_id: number | null;
  provider_offer_id_text: string | null;
  provider_merchant_id: number | null;
  catalog_offer_id: string | number | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | number | null;
  catalog_currency: string | null;
  catalog_policy_version: string | number | null;
  tracking_days: number | null;
  confirm_days: number | null;
  retention_days: number | null;
  source: string | null;
  deeplink: string | null;
  expires_at: string | null;
  expires_at_kind: 'date' | 'text' | 'null' | null;
  expires_at_text: string | null;
  null_fields: string[] | null;
  extra: unknown;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawScreenshotRow = {
  id: string;
  user_id: string;
  status: string | null;
  upload_url: string | null;
  extracted_text: string | null;
  merchant_id: string | null;
  confidence_score: string | number | null;
  expires_at: string;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawOfferRow = {
  id: string;
  offer_id: string | number | null;
  offer_name: string | null;
  offer_name_display: string | null;
  source: string | null;
  preview_url: string | null;
  commission_store: string | number | null;
  product_type: unknown;
  logo: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  logo_circle: string | null;
  banner: string | null;
  banner_mobile: string | null;
};

function isObjectIdLike(value: unknown): value is Types.ObjectId {
  return (
    value instanceof Types.ObjectId ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId')
  );
}

function normalizeObjectIdHex(value: unknown): string {
  if (isObjectIdLike(value)) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Invalid ObjectId value: ${String(value)}`);
}

function optionalObjectIdHex(value: unknown): string {
  if (value === undefined || value === null) {
    return new Types.ObjectId().toHexString();
  }
  return normalizeObjectIdHex(value);
}

function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('Invalid Date value');
    }
    return value.toISOString();
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid Date string: ${value}`);
    }
    return parsed.toISOString();
  }
  throw new Error('Timestamp must be a Date or ISO string');
}

function encodeFloat8(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(num)) return 'NaN';
  return String(num);
}

function encodeExactDecimal(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid exact_decimal number: ${String(value)}`);
    }
    return String(value);
  }
  throw new Error('exact_decimal must be a number or numeric string');
}

function decodeDecimal(value: string | number | null): number | undefined {
  if (value === null || value === undefined) return undefined;
  return typeof value === 'number' ? value : Number(value);
}

function decodeInstant(value: string | null): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return new Date(value);
}

function copyExtra(target: Record<string, unknown>, extra: unknown): void {
  if (extra === null || extra === undefined || typeof extra !== 'object') {
    return;
  }
  const parsed =
    typeof extra === 'string'
      ? (JSON.parse(extra) as Record<string, unknown>)
      : (extra as Record<string, unknown>);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return;
  }
  for (const [key, val] of Object.entries(parsed)) {
    if (key === '__proto__') {
      Object.defineProperty(target, key, {
        value: val,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    } else {
      target[key] = val;
    }
  }
}

function applyNullableField(
  out: Record<string, unknown>,
  value: unknown,
  key: string,
  nullFields: ReadonlySet<string>,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  } else if (nullFields.has(key)) {
    out[key] = null;
  }
}

function toMerchantRow(row: RawMerchantRow): LeanMerchant {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    merchant_id: row.merchant_id,
    brand_id: row.brand_id,
    brand_slug: row.brand_slug,
    merchant_name: row.merchant_name,
  };
  if (row.android_packages !== null)
    out.android_packages = row.android_packages;
  if (row.domains !== null) out.domains = row.domains;
  if (row.offer_id !== null) out.offer_id = row.offer_id;
  if (row.network_merchant_id !== null) {
    out.network_merchant_id = row.network_merchant_id;
  }
  if (row.cashback_rate !== null) out.cashback_rate = row.cashback_rate;
  if (row.affiliate_network !== null) {
    out.affiliate_network = row.affiliate_network;
  }
  if (row.supported_platforms !== null) {
    out.supported_platforms = row.supported_platforms;
  }
  if (row.enabled !== null) out.enabled = row.enabled;
  const threshold = decodeDecimal(row.confidence_threshold);
  if (threshold !== undefined) out.confidence_threshold = threshold;
  if (row.supply_status !== null) out.supply_status = row.supply_status;
  if (row.supply_blocker !== null) out.supply_blocker = row.supply_blocker;
  if (row.version !== null) out.__v = row.version;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out as unknown as LeanMerchant;
}

function toSettingsRow(row: RawSettingsRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  copyExtra(out, row.extra);
  out._id = new Types.ObjectId(row.id);
  out.user_id =
    row.user_id_kind === 'objectid'
      ? new Types.ObjectId(row.user_id)
      : row.user_id;
  if (row.enabled_present) out.enabled = row.enabled;
  if (row.usage_stats_enabled_present) {
    out.usage_stats_enabled = row.usage_stats_enabled;
  }
  if (row.notification_listener_enabled_present) {
    out.notification_listener_enabled = row.notification_listener_enabled;
  }
  if (row.screenshot_recovery_enabled_present) {
    out.screenshot_recovery_enabled = row.screenshot_recovery_enabled;
  }
  if (row.background_prompts_enabled_present) {
    out.background_prompts_enabled = row.background_prompts_enabled;
  }
  if (row.version !== null) out.__v = row.version;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function toDetectionRow(row: RawDetectionRow): Record<string, unknown> {
  const nulls = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    user_id: row.user_id,
    detection_method: row.detection_method,
  };
  if (row.merchant_id !== null) out.merchant_id = row.merchant_id;
  if (row.merchant_name !== null) out.merchant_name = row.merchant_name;
  if (row.brand_slug !== null) out.brand_slug = row.brand_slug;
  if (row.offer_id !== null) out.offer_id = row.offer_id;
  if (row.network_merchant_id !== null) {
    out.network_merchant_id = row.network_merchant_id;
  }
  if (row.cashback_rate !== null) out.cashback_rate = row.cashback_rate;
  const score = decodeDecimal(row.confidence_score);
  if (score !== undefined) out.confidence_score = score;
  if (row.matched !== null) out.matched = row.matched;
  applyNullableField(out, row.package_name, 'package_name', nulls);
  applyNullableField(out, row.url, 'url', nulls);
  applyNullableField(out, row.notification_text, 'notification_text', nulls);
  applyNullableField(out, row.screenshot_job_id, 'screenshot_job_id', nulls);
  applyNullableField(
    out,
    decodeInstant(row.observed_at) ?? null,
    'observed_at',
    nulls,
  );
  if (row.platform !== null) out.platform = row.platform;
  applyNullableField(out, row.app_version, 'app_version', nulls);
  out.recommended_action = row.recommended_action;
  applyNullableField(
    out,
    decodeInstant(row.expires_at) ?? null,
    'expires_at',
    nulls,
  );
  if (row.version !== null) out.__v = row.version;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function toActivationRow(row: RawActivationRow): Record<string, unknown> {
  const nulls = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = {};
  copyExtra(out, row.extra);
  out._id = new Types.ObjectId(row.id);
  if (row.user_id !== null) {
    out.user_id =
      row.user_id_kind === 'objectid'
        ? new Types.ObjectId(row.user_id)
        : row.user_id;
  }
  applyNullableField(out, row.detection_event_id, 'detection_event_id', nulls);
  if (row.merchant_id !== null) out.merchant_id = row.merchant_id;
  applyNullableField(out, row.offer_id, 'offer_id', nulls);
  if (row.network_merchant_id !== null) {
    out.network_merchant_id = row.network_merchant_id;
  }
  if (row.provider_offer_id !== null) {
    out.provider_offer_id = row.provider_offer_id;
  } else if (row.provider_offer_id_text !== null) {
    out.provider_offer_id = row.provider_offer_id_text;
  } else if (nulls.has('provider_offer_id')) {
    out.provider_offer_id = null;
  }
  if (row.provider_merchant_id !== null) {
    out.provider_merchant_id = row.provider_merchant_id;
  }
  const catalogOfferId = decodeDecimal(row.catalog_offer_id);
  if (catalogOfferId !== undefined) out.catalog_offer_id = catalogOfferId;
  if (row.catalog_offer_source !== null) {
    out.catalog_offer_source = row.catalog_offer_source;
  }
  const maxCap = decodeDecimal(row.catalog_max_cap);
  if (maxCap !== undefined) out.catalog_max_cap = maxCap;
  if (row.catalog_currency !== null) {
    out.catalog_currency = row.catalog_currency;
  }
  const policyVersion = decodeDecimal(row.catalog_policy_version);
  if (policyVersion !== undefined) {
    out.catalog_policy_version = policyVersion;
  }
  if (row.tracking_days !== null) out.tracking_days = row.tracking_days;
  if (row.confirm_days !== null) out.confirm_days = row.confirm_days;
  if (row.retention_days !== null) out.retention_days = row.retention_days;
  applyNullableField(out, row.source, 'source', nulls);
  if (row.deeplink !== null) out.deeplink = row.deeplink;
  if (row.expires_at_kind === 'date' && row.expires_at !== null) {
    out.expires_at = new Date(row.expires_at);
  } else if (row.expires_at_kind === 'text') {
    out.expires_at = row.expires_at_text;
  } else if (row.expires_at_kind === 'null') {
    out.expires_at = null;
  }
  if (row.version !== null) out.__v = row.version;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function toScreenshotRow(row: RawScreenshotRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    user_id: row.user_id,
  };
  if (row.status !== null) out.status = row.status;
  if (row.upload_url !== null) out.upload_url = row.upload_url;
  if (row.extracted_text !== null) out.extracted_text = row.extracted_text;
  if (row.merchant_id !== null) out.merchant_id = row.merchant_id;
  const score = decodeDecimal(row.confidence_score);
  if (score !== undefined) out.confidence_score = score;
  out.expires_at = new Date(row.expires_at);
  if (row.version !== null) out.__v = row.version;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function toLiveCatalogOfferRow(row: RawOfferRow): LiveCatalogOffer {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  const offerId = decodeDecimal(row.offer_id);
  if (offerId !== undefined) out.offer_id = offerId;
  if (row.offer_name !== null) out.offer_name = row.offer_name;
  if (row.offer_name_display !== null) {
    out.offer_name_display = row.offer_name_display;
  }
  if (row.source !== null) out.source = row.source;
  if (row.preview_url !== null) out.preview_url = row.preview_url;
  const commissionStore = decodeDecimal(row.commission_store);
  if (commissionStore !== undefined) out.commission_store = commissionStore;
  if (row.product_type !== null && row.product_type !== undefined) {
    out.product_type = row.product_type;
  }
  if (row.logo !== null) out.logo = row.logo;
  if (row.logo_desktop !== null) out.logo_desktop = row.logo_desktop;
  if (row.logo_mobile !== null) out.logo_mobile = row.logo_mobile;
  if (row.logo_circle !== null) out.logo_circle = row.logo_circle;
  if (row.banner !== null) out.banner = row.banner;
  if (row.banner_mobile !== null) out.banner_mobile = row.banner_mobile;
  return out as LiveCatalogOffer;
}

type ColumnKind =
  'objectid' | 'text' | 'boolean' | 'bigint' | 'float8' | 'jsonb_array';

type ColumnSpec = {
  readonly column: PgRawSql;
  readonly kind: ColumnKind;
};

const OFFER_FILTER_COLUMNS: Readonly<Record<string, ColumnSpec>> = {
  _id: { column: pgRaw('id'), kind: 'objectid' },
  offer_id: { column: pgRaw('offer_id'), kind: 'bigint' },
  merchant_id: { column: pgRaw('merchant_id'), kind: 'bigint' },
  offer_name: { column: pgRaw('offer_name'), kind: 'text' },
  offer_name_display: { column: pgRaw('offer_name_display'), kind: 'text' },
  source: { column: pgRaw('source'), kind: 'text' },
  disabled: { column: pgRaw('disabled'), kind: 'boolean' },
  status: { column: pgRaw('status'), kind: 'text' },
  partner_availability: {
    column: pgRaw('partner_availability'),
    kind: 'text',
  },
  cashback_allowed: { column: pgRaw('cashback_allowed'), kind: 'boolean' },
  is_global: { column: pgRaw('is_global'), kind: 'boolean' },
  countries_iso: { column: pgRaw('countries_iso'), kind: 'jsonb_array' },
};

const DETECTION_FILTER_COLUMNS: Readonly<Record<string, ColumnSpec>> = {
  _id: { column: pgRaw('id'), kind: 'objectid' },
  user_id: { column: pgRaw('user_id'), kind: 'text' },
  detection_method: { column: pgRaw('detection_method'), kind: 'text' },
  merchant_id: { column: pgRaw('merchant_id'), kind: 'text' },
  merchant_name: { column: pgRaw('merchant_name'), kind: 'text' },
  brand_slug: { column: pgRaw('brand_slug'), kind: 'text' },
  offer_id: { column: pgRaw('offer_id'), kind: 'float8' },
  network_merchant_id: {
    column: pgRaw('network_merchant_id'),
    kind: 'float8',
  },
  matched: { column: pgRaw('matched'), kind: 'boolean' },
  platform: { column: pgRaw('platform'), kind: 'text' },
  screenshot_job_id: { column: pgRaw('screenshot_job_id'), kind: 'text' },
  recommended_action: { column: pgRaw('recommended_action'), kind: 'text' },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !isObjectIdLike(value)
  );
}

function arrayCastFor(kind: ColumnKind): PgRawSql {
  switch (kind) {
    case 'bigint':
      return pgRaw('bigint[]');
    case 'float8':
      return pgRaw('float8[]');
    case 'boolean':
      return pgRaw('boolean[]');
    case 'objectid':
    case 'text':
    case 'jsonb_array':
      return pgRaw('text[]');
  }
}

function coerceScalar(
  spec: ColumnSpec,
  value: unknown,
): { ok: true; param: PgSqlFragment } | { ok: false } {
  switch (spec.kind) {
    case 'objectid':
      if (isObjectIdLike(value)) {
        return { ok: true, param: pgSql`${value.toHexString()}` };
      }
      if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
        return { ok: true, param: pgSql`${value.toLowerCase()}` };
      }
      throw new Error(`Invalid ObjectId filter value: ${String(value)}`);
    case 'text':
      if (typeof value !== 'string') return { ok: false };
      return { ok: true, param: pgSql`${value}` };
    case 'boolean':
      if (typeof value !== 'boolean') return { ok: false };
      return { ok: true, param: pgSql`${value}` };
    case 'bigint': {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isSafeInteger(num)) return { ok: false };
      return { ok: true, param: pgSql`${String(num)}::bigint` };
    }
    case 'float8': {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(num)) return { ok: false };
      return { ok: true, param: pgSql`${String(num)}::float8` };
    }
    case 'jsonb_array':
      if (typeof value !== 'string') return { ok: false };
      return { ok: true, param: pgSql`${value}` };
  }
}

function coerceArrayElement(kind: ColumnKind, value: unknown): unknown {
  switch (kind) {
    case 'objectid':
      return normalizeObjectIdHex(value);
    case 'bigint': {
      const num = typeof value === 'number' ? value : Number(value);
      return Number.isSafeInteger(num) ? String(num) : null;
    }
    case 'float8': {
      const num = typeof value === 'number' ? value : Number(value);
      return Number.isFinite(num) ? num : null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : null;
    case 'text':
    case 'jsonb_array':
      return typeof value === 'string' ? value : null;
  }
}

function compileFieldCondition(
  spec: ColumnSpec,
  value: unknown,
): PgSqlFragment {
  if (value === null) {
    return pgSql`${spec.column} IS NULL`;
  }
  if (!isPlainRecord(value)) {
    if (spec.kind === 'jsonb_array') {
      if (typeof value !== 'string') return pgSql`FALSE`;
      return pgSql`(jsonb_typeof(${spec.column}) = 'array' AND ${spec.column} ?| ${[value]}::text[])`;
    }
    const coerced = coerceScalar(spec, value);
    if (!coerced.ok) return pgSql`FALSE`;
    return pgSql`${spec.column} = ${coerced.param}`;
  }

  const keys = Object.keys(value);
  if (keys.length === 0) return pgSql`TRUE`;
  const parts: PgSqlFragment[] = [];

  for (const op of keys) {
    const operand = value[op];
    if (op === '$eq') {
      parts.push(compileFieldCondition(spec, operand));
    } else if (op === '$ne') {
      if (operand === null) {
        parts.push(pgSql`${spec.column} IS NOT NULL`);
      } else {
        const coerced = coerceScalar(spec, operand);
        if (!coerced.ok) {
          parts.push(pgSql`TRUE`);
        } else {
          parts.push(pgSql`${spec.column} IS DISTINCT FROM ${coerced.param}`);
        }
      }
    } else if (op === '$in' || op === '$nin') {
      if (!Array.isArray(operand)) {
        throw new Error(`Filter operator ${op} expects an array`);
      }
      const hasNull = operand.some((item) => item === null);
      const nonNull = operand
        .filter((item) => item !== null)
        .map((item) => coerceArrayElement(spec.kind, item))
        .filter((item) => item !== null);

      if (op === '$in') {
        if (spec.kind === 'jsonb_array') {
          const tokens = nonNull.filter(
            (v): v is string => typeof v === 'string',
          );
          if (tokens.length === 0 && !hasNull) {
            parts.push(pgSql`FALSE`);
          } else if (tokens.length > 0 && hasNull) {
            parts.push(
              pgSql`(${spec.column} IS NULL OR (jsonb_typeof(${spec.column}) = 'array' AND ${spec.column} ?| ${tokens}::text[]))`,
            );
          } else if (tokens.length > 0) {
            parts.push(
              pgSql`(jsonb_typeof(${spec.column}) = 'array' AND ${spec.column} ?| ${tokens}::text[])`,
            );
          } else {
            parts.push(pgSql`${spec.column} IS NULL`);
          }
        } else if (nonNull.length === 0 && !hasNull) {
          parts.push(pgSql`FALSE`);
        } else if (nonNull.length > 0 && hasNull) {
          parts.push(
            pgSql`(${spec.column} IS NULL OR ${spec.column} = ANY(${nonNull}::${arrayCastFor(spec.kind)}))`,
          );
        } else if (nonNull.length > 0) {
          parts.push(
            pgSql`${spec.column} = ANY(${nonNull}::${arrayCastFor(spec.kind)})`,
          );
        } else {
          parts.push(pgSql`${spec.column} IS NULL`);
        }
      } else {
        // $nin
        if (nonNull.length === 0 && !hasNull) {
          parts.push(pgSql`TRUE`);
        } else if (nonNull.length > 0 && hasNull) {
          parts.push(
            pgSql`(${spec.column} IS NOT NULL AND NOT (${spec.column} = ANY(${nonNull}::${arrayCastFor(spec.kind)})))`,
          );
        } else if (nonNull.length > 0) {
          parts.push(
            pgSql`(${spec.column} IS NULL OR NOT (${spec.column} = ANY(${nonNull}::${arrayCastFor(spec.kind)})))`,
          );
        } else {
          parts.push(pgSql`${spec.column} IS NOT NULL`);
        }
      }
    } else {
      throw new Error(`Unsupported filter operator: ${op}`);
    }
  }

  return parts.length === 1 ? parts[0] : pgSql`(${pgJoin(parts, ' AND ')})`;
}

function compileFilter(
  filter: Record<string, unknown>,
  columns: Readonly<Record<string, ColumnSpec>>,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$and' || key === '$or') {
      if (!Array.isArray(value)) {
        throw new Error(`Filter ${key} expects an array`);
      }
      if (value.length === 0) {
        clauses.push(key === '$and' ? pgSql`TRUE` : pgSql`FALSE`);
        continue;
      }
      const sub = value.map((branch) => {
        if (!isPlainRecord(branch)) {
          throw new Error(`Filter ${key} branch must be an object`);
        }
        return compileFilter(branch, columns);
      });
      const sep = key === '$and' ? ' AND ' : ' OR ';
      clauses.push(pgSql`(${pgJoin(sub, sep)})`);
      continue;
    }

    const spec = columns[key];
    if (!spec) {
      throw new Error(`Unsupported filter field: ${key}`);
    }
    clauses.push(compileFieldCondition(spec, value));
  }
  if (clauses.length === 0) return pgSql`TRUE`;
  return clauses.length === 1 ? clauses[0] : pgJoin(clauses, ' AND ');
}

function encodeIdAndKind(value: unknown): {
  id: string | null;
  kind: 'string' | 'objectid' | null;
} {
  if (value === undefined || value === null) return { id: null, kind: null };
  if (typeof value === 'string') return { id: value, kind: 'string' };
  if (isObjectIdLike(value)) {
    return { id: value.toHexString(), kind: 'objectid' };
  }
  throw new TypeError('user_id must be a string or ObjectId');
}

function encodeExpiresAt(value: unknown): {
  at: string | null;
  kind: 'date' | 'text' | 'null' | null;
  text: string | null;
} {
  if (value === undefined) return { at: null, kind: null, text: null };
  if (value === null) return { at: null, kind: 'null', text: null };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('Invalid expires_at Date');
    }
    return { at: value.toISOString(), kind: 'date', text: null };
  }
  if (typeof value === 'string') {
    return { at: null, kind: 'text', text: value };
  }
  throw new Error('expires_at must be a Date, string, or null');
}

class PostgresOfferCashbackAllowedReads extends OfferCashbackAllowedPort {
  constructor(
    private readonly db: PgQueryExecutor,
    private readonly offersTable: PgRawSql,
  ) {
    super();
  }

  async existsFlaggedInvolveProgramme(offerId: number): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }

  async distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]> {
    if (!Number.isSafeInteger(offerId)) return [];
    const rows = await this.db.query<{ provider_offer_id: string | number }>(
      pgSql`SELECT DISTINCT provider_offer_id
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = 'involve' OR source IS NULL)
              AND provider_offer_id IS NOT NULL`,
    );
    return rows.map((row) =>
      typeof row.provider_offer_id === 'number'
        ? row.provider_offer_id
        : Number(row.provider_offer_id),
    );
  }

  async existsInvolveProgrammeForbidden(programmeId: number): Promise<boolean> {
    if (!Number.isSafeInteger(programmeId)) return false;
    const idParam = String(programmeId);
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
              AND (offer_id = ${idParam}::bigint OR provider_offer_id = ${idParam}::bigint)
            LIMIT 1`,
    );
    return row !== null;
  }

  async existsProgrammeForbiddenForSource(
    source: OfferSource,
    offerId: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const sourceFilter =
      source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${source}`;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND ${sourceFilter}
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }
}

/**
 * `GototrackPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6413 Part 2c).
 * Mirrors `MongoGototrackAdapter` across the five `gogosense_*` tables and
 * `offers`. Every query uses bound parameters; store errors throw.
 */
export class PostgresGototrackAdapter extends GototrackPort {
  private readonly db: PgQueryExecutor;
  private readonly merchantsTable: PgRawSql;
  private readonly userSettingsTable: PgRawSql;
  private readonly detectionEventsTable: PgRawSql;
  private readonly activationEventsTable: PgRawSql;
  private readonly screenshotJobsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly cashbackAllowedReads: OfferCashbackAllowedPort;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.merchantsTable = pgTable('gogosense_merchants', schema);
    this.userSettingsTable = pgTable('gogosense_user_settings', schema);
    this.detectionEventsTable = pgTable('gogosense_detection_events', schema);
    this.activationEventsTable = pgTable('gogosense_activation_events', schema);
    this.screenshotJobsTable = pgTable('gogosense_screenshot_jobs', schema);
    this.offersTable = pgTable('offers', schema);
    this.cashbackAllowedReads = new PostgresOfferCashbackAllowedReads(
      this.db,
      this.offersTable,
    );
  }

  async listEnabledMerchants(): Promise<LeanMerchant[]> {
    const rows = await this.db.query<RawMerchantRow>(
      pgSql`SELECT ${MERCHANT_COLUMNS}
            FROM ${this.merchantsTable}
            WHERE enabled = true
            ORDER BY seq ASC`,
    );
    return rows.map(toMerchantRow);
  }

  async readLiveCatalogOffers(
    liveFilter: Record<string, unknown>,
  ): Promise<LiveCatalogOffer[]> {
    const whereClause = compileFilter(liveFilter, OFFER_FILTER_COLUMNS);
    const rows = await this.db.query<RawOfferRow>(
      pgSql`SELECT ${OFFER_COLUMNS}
            FROM ${this.offersTable}
            WHERE ${whereClause}`,
    );
    return rows.map(toLiveCatalogOfferRow);
  }

  async readUserSettings(
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<RawSettingsRow>(
      pgSql`SELECT ${SETTINGS_COLUMNS}
            FROM ${this.userSettingsTable}
            WHERE user_id = ${userId} AND user_id_kind = 'string'
            LIMIT 1`,
    );
    return row ? toSettingsRow(row) : null;
  }

  async insertDetectionEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = optionalObjectIdHex(row._id);
    const now = new Date();
    const createdAt = asIsoOrNull(row.createdAt) ?? now.toISOString();
    const updatedAt = asIsoOrNull(row.updatedAt) ?? createdAt;

    const nullFields: string[] = [];
    const trackNull = (key: string) => {
      if (row[key] === null) nullFields.push(key);
    };
    trackNull('observed_at');
    trackNull('expires_at');
    trackNull('package_name');
    trackNull('url');
    trackNull('notification_text');
    trackNull('screenshot_job_id');
    trackNull('app_version');

    const matched = row.matched === undefined ? false : row.matched;
    const version = row.__v === undefined ? 0 : row.__v;

    const inserted = await this.db.queryOne<RawDetectionRow>(
      pgSql`INSERT INTO ${this.detectionEventsTable} (
              id, user_id, detection_method, merchant_id, merchant_name,
              brand_slug, offer_id, network_merchant_id, cashback_rate,
              confidence_score, matched, package_name, url, notification_text,
              screenshot_job_id, observed_at, platform, app_version,
              recommended_action, expires_at, null_fields, version,
              created_at, updated_at
            ) VALUES (
              ${id},
              ${row.user_id ?? null},
              ${row.detection_method ?? null},
              ${row.merchant_id ?? null},
              ${row.merchant_name ?? null},
              ${row.brand_slug ?? null},
              ${encodeFloat8(row.offer_id)}::float8,
              ${encodeFloat8(row.network_merchant_id)}::float8,
              ${row.cashback_rate ?? null},
              ${encodeExactDecimal(row.confidence_score)}::numeric,
              ${matched},
              ${row.package_name ?? null},
              ${row.url ?? null},
              ${row.notification_text ?? null},
              ${row.screenshot_job_id ?? null},
              ${asIsoOrNull(row.observed_at)}::timestamptz,
              ${row.platform ?? null},
              ${row.app_version ?? null},
              ${row.recommended_action ?? null},
              ${asIsoOrNull(row.expires_at)}::timestamptz,
              ${nullFields.length > 0 ? nullFields : null}::text[],
              ${version},
              ${createdAt}::timestamptz,
              ${updatedAt}::timestamptz
            )
            RETURNING ${DETECTION_COLUMNS}`,
    );
    if (inserted === null) {
      throw new Error('insertDetectionEvent returned no row');
    }
    return toDetectionRow(inserted);
  }

  async findActivationByUserAndDetection(
    userId: string,
    detectionEventIdHex: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<RawActivationRow>(
      pgSql`SELECT ${ACTIVATION_COLUMNS}
            FROM ${this.activationEventsTable}
            WHERE user_id = ${userId}
              AND user_id_kind = 'string'
              AND detection_event_id = ${detectionEventIdHex}
              AND detection_event_id IS NOT NULL
            LIMIT 1`,
    );
    return row ? toActivationRow(row) : null;
  }

  async insertActivationEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = optionalObjectIdHex(row._id);
    const owner = encodeIdAndKind(row.user_id);
    const now = new Date();
    const createdAt = asIsoOrNull(row.createdAt) ?? now.toISOString();
    const updatedAt = asIsoOrNull(row.updatedAt) ?? createdAt;

    const nullFields: string[] = [];
    if (row.detection_event_id === null) nullFields.push('detection_event_id');
    if (row.offer_id === null) nullFields.push('offer_id');
    if (row.provider_offer_id === null) nullFields.push('provider_offer_id');
    if (row.source === null) nullFields.push('source');

    const detectionEventId =
      row.detection_event_id === undefined || row.detection_event_id === null
        ? null
        : isObjectIdLike(row.detection_event_id)
          ? row.detection_event_id.toHexString()
          : String(row.detection_event_id);

    let providerOfferNum: string | null = null;
    let providerOfferText: string | null = null;
    if (typeof row.provider_offer_id === 'number') {
      providerOfferNum = encodeFloat8(row.provider_offer_id);
    } else if (typeof row.provider_offer_id === 'string') {
      providerOfferText = row.provider_offer_id;
    }

    const catalogCurrency =
      typeof row.catalog_currency === 'string'
        ? row.catalog_currency.toUpperCase()
        : (row.catalog_currency ?? null);

    const expiry = encodeExpiresAt(row.expires_at);
    const deeplink = row.deeplink === undefined ? '' : row.deeplink;
    const version = row.__v === undefined ? 0 : row.__v;

    try {
      const inserted = await this.db.queryOne<RawActivationRow>(
        pgSql`INSERT INTO ${this.activationEventsTable} (
                id, user_id, user_id_kind, detection_event_id, merchant_id,
                offer_id, network_merchant_id, provider_offer_id,
                provider_offer_id_text, provider_merchant_id,
                catalog_offer_id, catalog_offer_source, catalog_max_cap,
                catalog_currency, catalog_policy_version, tracking_days,
                confirm_days, retention_days, source, deeplink,
                expires_at, expires_at_kind, expires_at_text,
                null_fields, version, created_at, updated_at
              ) VALUES (
                ${id},
                ${owner.id},
                ${owner.kind},
                ${detectionEventId},
                ${row.merchant_id ?? null},
                ${encodeFloat8(row.offer_id)}::float8,
                ${encodeFloat8(row.network_merchant_id)}::float8,
                ${providerOfferNum}::float8,
                ${providerOfferText},
                ${encodeFloat8(row.provider_merchant_id)}::float8,
                ${row.catalog_offer_id === undefined || row.catalog_offer_id === null ? null : String(row.catalog_offer_id)}::bigint,
                ${row.catalog_offer_source ?? null},
                ${encodeExactDecimal(row.catalog_max_cap)}::numeric,
                ${catalogCurrency},
                ${row.catalog_policy_version === undefined || row.catalog_policy_version === null ? null : String(row.catalog_policy_version)}::bigint,
                ${row.tracking_days ?? null},
                ${row.confirm_days ?? null},
                ${row.retention_days ?? null},
                ${row.source ?? null},
                ${deeplink},
                ${expiry.at}::timestamptz,
                ${expiry.kind},
                ${expiry.text},
                ${nullFields.length > 0 ? nullFields : null}::text[],
                ${version},
                ${createdAt}::timestamptz,
                ${updatedAt}::timestamptz
              )
              RETURNING ${ACTIVATION_COLUMNS}`,
      );
      if (inserted === null) {
        throw new Error('insertActivationEvent returned no row');
      }
      return toActivationRow(inserted);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new GototrackActivationDuplicateError({ cause: error });
      }
      throw error;
    }
  }

  async patchActivationDeeplink(
    activationId: Types.ObjectId,
    deeplink: string,
  ): Promise<Record<string, unknown> | null> {
    const id = normalizeObjectIdHex(activationId);
    const updated = await this.db.queryOne<RawActivationRow>(
      pgSql`UPDATE ${this.activationEventsTable}
            SET deeplink = ${deeplink},
                updated_at = ${new Date().toISOString()}::timestamptz
            WHERE id = ${id}
            RETURNING ${ACTIVATION_COLUMNS}`,
    );
    return updated ? toActivationRow(updated) : null;
  }

  async deleteActivationById(id: Types.ObjectId): Promise<void> {
    await this.db.execute(
      pgSql`DELETE FROM ${this.activationEventsTable}
            WHERE id = ${normalizeObjectIdHex(id)}`,
    );
  }

  async findEnabledMerchant(merchantId: string): Promise<LeanMerchant | null> {
    const trimmed = requireTrimmedString(merchantId, 128, 'merchant id');
    const row = await this.db.queryOne<RawMerchantRow>(
      pgSql`SELECT ${MERCHANT_COLUMNS}
            FROM ${this.merchantsTable}
            WHERE merchant_id = ${trimmed} AND enabled = true
            LIMIT 1`,
    );
    return row ? toMerchantRow(row) : null;
  }

  async findMatchedDetection(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const whereClause = compileFilter(filter, DETECTION_FILTER_COLUMNS);
    const row = await this.db.queryOne<RawDetectionRow>(
      pgSql`SELECT ${DETECTION_COLUMNS}
            FROM ${this.detectionEventsTable}
            WHERE ${whereClause}
            LIMIT 1`,
    );
    return row ? toDetectionRow(row) : null;
  }

  async listMemberDetections(
    userId: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<RawDetectionRow>(
      pgSql`SELECT ${DETECTION_COLUMNS}
            FROM ${this.detectionEventsTable}
            WHERE user_id = ${userId}
            ORDER BY observed_at DESC NULLS LAST
            LIMIT 50`,
    );
    return rows.map(toDetectionRow);
  }

  async listMemberActivations(
    userId: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<RawActivationRow>(
      pgSql`SELECT ${ACTIVATION_COLUMNS}
            FROM ${this.activationEventsTable}
            WHERE user_id = ${userId} AND user_id_kind = 'string'
            ORDER BY created_at DESC NULLS LAST
            LIMIT 50`,
    );
    return rows.map(toActivationRow);
  }

  async insertScreenshotJob(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = optionalObjectIdHex(row._id);
    const now = new Date();
    const createdAt = asIsoOrNull(row.createdAt) ?? now.toISOString();
    const updatedAt = asIsoOrNull(row.updatedAt) ?? createdAt;
    const status = row.status === undefined ? 'pending' : row.status;
    const version = row.__v === undefined ? 0 : row.__v;

    const inserted = await this.db.queryOne<RawScreenshotRow>(
      pgSql`INSERT INTO ${this.screenshotJobsTable} (
              id, user_id, status, upload_url, extracted_text, merchant_id,
              confidence_score, expires_at, version, created_at, updated_at
            ) VALUES (
              ${id},
              ${row.user_id ?? null},
              ${status},
              ${row.upload_url ?? null},
              ${row.extracted_text ?? null},
              ${row.merchant_id ?? null},
              ${encodeExactDecimal(row.confidence_score)}::numeric,
              ${asIsoOrNull(row.expires_at)}::timestamptz,
              ${version},
              ${createdAt}::timestamptz,
              ${updatedAt}::timestamptz
            )
            RETURNING ${SCREENSHOT_COLUMNS}`,
    );
    if (inserted === null) {
      throw new Error('insertScreenshotJob returned no row');
    }
    return toScreenshotRow(inserted);
  }

  async findActiveScreenshotJob(
    jobId: Types.ObjectId,
    userId: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<RawScreenshotRow>(
      pgSql`SELECT ${SCREENSHOT_COLUMNS}
            FROM ${this.screenshotJobsTable}
            WHERE id = ${normalizeObjectIdHex(jobId)}
              AND user_id = ${userId}
              AND expires_at > ${now.toISOString()}::timestamptz
            LIMIT 1`,
    );
    return row ? toScreenshotRow(row) : null;
  }

  async upsertUserSettings(
    userId: string,
    update: Record<string, boolean>,
  ): Promise<Record<string, unknown>> {
    const has = (key: string) => typeof update[key] === 'boolean';
    const hasEnabled = has('enabled');
    const hasUsageStats = has('usage_stats_enabled');
    const hasNotificationListener = has('notification_listener_enabled');
    const hasScreenshotRecovery = has('screenshot_recovery_enabled');
    const hasBackgroundPrompts = has('background_prompts_enabled');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<RawSettingsRow>(
      pgSql`INSERT INTO ${this.userSettingsTable} (
              id, user_id, user_id_kind,
              enabled, enabled_present,
              usage_stats_enabled, usage_stats_enabled_present,
              notification_listener_enabled, notification_listener_enabled_present,
              screenshot_recovery_enabled, screenshot_recovery_enabled_present,
              background_prompts_enabled, background_prompts_enabled_present,
              version,
              created_at, updated_at
            ) VALUES (
              ${new Types.ObjectId().toHexString()},
              ${userId},
              'string',
              ${hasEnabled ? update.enabled : false},
              true,
              ${hasUsageStats ? update.usage_stats_enabled : false},
              true,
              ${hasNotificationListener ? update.notification_listener_enabled : false},
              true,
              ${hasScreenshotRecovery ? update.screenshot_recovery_enabled : true},
              true,
              ${hasBackgroundPrompts ? update.background_prompts_enabled : false},
              true,
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            ON CONFLICT (user_id, user_id_kind) DO UPDATE SET
              enabled = CASE WHEN ${hasEnabled} THEN EXCLUDED.enabled ELSE ${this.userSettingsTable}.enabled END,
              enabled_present = CASE WHEN ${hasEnabled} THEN true ELSE ${this.userSettingsTable}.enabled_present END,
              usage_stats_enabled = CASE WHEN ${hasUsageStats} THEN EXCLUDED.usage_stats_enabled ELSE ${this.userSettingsTable}.usage_stats_enabled END,
              usage_stats_enabled_present = CASE WHEN ${hasUsageStats} THEN true ELSE ${this.userSettingsTable}.usage_stats_enabled_present END,
              notification_listener_enabled = CASE WHEN ${hasNotificationListener} THEN EXCLUDED.notification_listener_enabled ELSE ${this.userSettingsTable}.notification_listener_enabled END,
              notification_listener_enabled_present = CASE WHEN ${hasNotificationListener} THEN true ELSE ${this.userSettingsTable}.notification_listener_enabled_present END,
              screenshot_recovery_enabled = CASE WHEN ${hasScreenshotRecovery} THEN EXCLUDED.screenshot_recovery_enabled ELSE ${this.userSettingsTable}.screenshot_recovery_enabled END,
              screenshot_recovery_enabled_present = CASE WHEN ${hasScreenshotRecovery} THEN true ELSE ${this.userSettingsTable}.screenshot_recovery_enabled_present END,
              background_prompts_enabled = CASE WHEN ${hasBackgroundPrompts} THEN EXCLUDED.background_prompts_enabled ELSE ${this.userSettingsTable}.background_prompts_enabled END,
              background_prompts_enabled_present = CASE WHEN ${hasBackgroundPrompts} THEN true ELSE ${this.userSettingsTable}.background_prompts_enabled_present END,
              updated_at = EXCLUDED.updated_at
            RETURNING ${SETTINGS_COLUMNS}`,
    );
    if (row === null) {
      throw new Error('upsertUserSettings returned no row');
    }
    return toSettingsRow(row);
  }

  offerCashbackAllowedReads(): OfferCashbackAllowedPort {
    return this.cashbackAllowedReads;
  }
}
