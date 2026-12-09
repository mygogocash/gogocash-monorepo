import { Types } from 'mongoose';

import {
  buildOfferExtraUpdateExpr,
  OFFER_BOOL_FIELDS,
  OFFER_DATE_FIELDS,
  OFFER_JSONB_FIELDS,
  OFFER_NUMERIC_FIELDS,
  OFFER_STRING_FIELDS,
} from 'src/admin/admin-offer-postgres.helpers';
import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  toIsoParam,
} from 'src/admin/admin-b2-pg.helpers';
import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';

import type { GroupingMovingOutRow } from './brand-ops.port';
import {
  BRAND_UTC_FMT,
  decodeBrandRow,
  decodeOfferRowForBrand,
  type PgBrandFullRow,
  type PgBrandOfferSqlRow,
} from './brand-postgres.helpers';
import type { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import type { BrandSwitchedOff } from './schemas/brand.schema';

const SHOP_STATUSES = new Set(['draft', 'published', 'archived']);
const FULFILLMENT_OWNERS = new Set(['gogocash']);
const ROUTE_MODES = new Set(['legacy', 'route-priority']);
const MEDIA_PROVIDERS = new Set(['r2', 'legacy-unverified']);
const MEDIA_OWNERSHIPS = new Set(['command-owned', 'legacy-unverified']);

const TRIMMED_BRAND_STRINGS = new Set([
  'brand_name',
  'brand_slug',
  'default_country',
  'logo',
  'logo_circle',
  'banner',
  'description',
  'shop_slug',
  'support_email',
  'support_url',
  'return_policy',
  'shipping_policy',
]);

const LOWERCASED_BRAND_STRINGS = new Set(['brand_slug', 'shop_slug']);

type BrandColumnKind = 'scalar' | 'text[]' | 'jsonb';

const BRAND_WRITABLE_COLUMNS: ReadonlyArray<{
  readonly field: string;
  readonly column: string;
  readonly kind: BrandColumnKind;
}> = [
  { field: 'brand_name', column: 'brand_name', kind: 'scalar' },
  { field: 'brand_slug', column: 'brand_slug', kind: 'scalar' },
  { field: 'former_slugs', column: 'former_slugs', kind: 'text[]' },
  { field: 'default_country', column: 'default_country', kind: 'scalar' },
  { field: 'is_global', column: 'is_global', kind: 'scalar' },
  { field: 'countries', column: 'countries', kind: 'text[]' },
  { field: 'logo', column: 'logo', kind: 'scalar' },
  { field: 'logo_asset', column: 'logo_asset', kind: 'jsonb' },
  { field: 'logo_circle', column: 'logo_circle', kind: 'scalar' },
  { field: 'logo_circle_asset', column: 'logo_circle_asset', kind: 'jsonb' },
  { field: 'banner', column: 'banner', kind: 'scalar' },
  { field: 'banner_asset', column: 'banner_asset', kind: 'jsonb' },
  { field: 'description', column: 'description', kind: 'scalar' },
  { field: 'categories', column: 'categories', kind: 'text[]' },
  { field: 'shop_slug', column: 'shop_slug', kind: 'scalar' },
  { field: 'shop_status', column: 'shop_status', kind: 'scalar' },
  { field: 'shop_visible', column: 'shop_visible', kind: 'scalar' },
  { field: 'fulfillment_owner', column: 'fulfillment_owner', kind: 'scalar' },
  { field: 'support_email', column: 'support_email', kind: 'scalar' },
  { field: 'support_url', column: 'support_url', kind: 'scalar' },
  { field: 'return_policy', column: 'return_policy', kind: 'scalar' },
  { field: 'shipping_policy', column: 'shipping_policy', kind: 'scalar' },
  { field: 'disabled', column: 'disabled', kind: 'scalar' },
  { field: 'route_mode', column: 'route_mode', kind: 'scalar' },
  { field: 'main_links', column: 'main_links', kind: 'jsonb' },
  { field: 'program_orders', column: 'program_orders', kind: 'jsonb' },
  { field: 'switched_off', column: 'switched_off', kind: 'jsonb' },
];

const BRAND_COLUMN_MAP = new Map(
  BRAND_WRITABLE_COLUMNS.map((c) => [c.field, c] as const),
);

const BRAND_SCHEMA_DEFAULTS: Readonly<Record<string, unknown>> = {
  is_global: false,
  categories: [],
  shop_status: 'draft',
  shop_visible: false,
  fulfillment_owner: 'gogocash',
  disabled: false,
  route_mode: 'legacy',
};

const OFFER_KIND_RAW_PAIRS: Readonly<
  Record<string, readonly [string | null, string | null]>
> = {
  countries: ['countries_kind', 'countries_raw'],
  offer_id: ['offer_id_kind', 'offer_id_raw'],
  max_cap: ['max_cap_kind', 'max_cap_raw'],
  commission_store: ['commission_store_kind', 'commission_store_raw'],
  upsize_max_cap: ['upsize_max_cap_kind', 'upsize_max_cap_raw'],
  source: ['source_kind', null],
  brand_id: ['brand_id_kind', 'brand_id_raw'],
  validation_terms: ['validation_terms_kind', 'validation_terms_raw'],
  payment_terms: ['payment_terms_kind', 'payment_terms_raw'],
  upsize_special_commission: [
    'upsize_special_commission_kind',
    'upsize_special_commission_raw',
  ],
};

function makeValidationError(message: string): Error {
  const err = new Error(message);
  err.name = 'ValidationError';
  return err;
}

function normalizeJsonValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeJsonValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = normalizeJsonValue(v);
    }
    return out;
  }
  return value;
}

function validateBrandAsset(field: string, value: unknown): void {
  if (value === null) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw makeValidationError(`${field} must be an object`);
  }
  const asset = value as Record<string, unknown>;
  if (
    typeof asset.provider !== 'string' ||
    !MEDIA_PROVIDERS.has(asset.provider)
  ) {
    throw makeValidationError(`${field}.provider is invalid`);
  }
  if (
    typeof asset.ownership !== 'string' ||
    !MEDIA_OWNERSHIPS.has(asset.ownership)
  ) {
    throw makeValidationError(`${field}.ownership is invalid`);
  }
  if (typeof asset.url !== 'string' || asset.url.length === 0) {
    throw makeValidationError(`${field}.url is required`);
  }
}

function validateBrandPatchFields(
  patch: Readonly<Record<string, unknown>>,
): void {
  if (
    patch.shop_status !== undefined &&
    patch.shop_status !== null &&
    (typeof patch.shop_status !== 'string' ||
      !SHOP_STATUSES.has(patch.shop_status))
  ) {
    throw makeValidationError('shop_status is invalid');
  }
  if (
    patch.fulfillment_owner !== undefined &&
    patch.fulfillment_owner !== null &&
    (typeof patch.fulfillment_owner !== 'string' ||
      !FULFILLMENT_OWNERS.has(patch.fulfillment_owner))
  ) {
    throw makeValidationError('fulfillment_owner is invalid');
  }
  if (
    patch.route_mode !== undefined &&
    patch.route_mode !== null &&
    (typeof patch.route_mode !== 'string' || !ROUTE_MODES.has(patch.route_mode))
  ) {
    throw makeValidationError('route_mode is invalid');
  }
  for (const assetField of [
    'logo_asset',
    'logo_circle_asset',
    'banner_asset',
  ] as const) {
    if (
      Object.prototype.hasOwnProperty.call(patch, assetField) &&
      patch[assetField] !== undefined
    ) {
      validateBrandAsset(assetField, patch[assetField]);
    }
  }
}

function castBrandPatchValue(field: string, raw: unknown): unknown {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw === 'string' && TRIMMED_BRAND_STRINGS.has(field)) {
    const trimmed = raw.trim();
    return LOWERCASED_BRAND_STRINGS.has(field)
      ? trimmed.toLowerCase()
      : trimmed;
  }
  if (
    field === 'main_links' ||
    field === 'program_orders' ||
    field === 'switched_off' ||
    field === 'logo_asset' ||
    field === 'logo_circle_asset' ||
    field === 'banner_asset'
  ) {
    return normalizeJsonValue(raw);
  }
  return raw;
}

export function buildBrandPatchSetsSql(
  patch: Readonly<Record<string, unknown>>,
  nowIso: string,
): PgSqlFragment[] {
  validateBrandPatchFields(patch);
  const sets: PgSqlFragment[] = [];
  const nullAdded: string[] = [];
  const nullRemoved: string[] = ['updatedAt', 'updated_at'];
  const rawRemoveKeys: string[] = ['updatedAt', 'updated_at'];

  for (const [field, raw] of Object.entries(patch)) {
    if (raw === undefined) continue;
    const spec = BRAND_COLUMN_MAP.get(field);
    if (!spec) continue;
    const value = castBrandPatchValue(field, raw);
    if (value === null) {
      sets.push(pgSql`${pgRaw(`"${spec.column}"`)} = NULL`);
      nullAdded.push(field);
    } else if (spec.kind === 'jsonb') {
      sets.push(
        pgSql`${pgRaw(`"${spec.column}"`)} = ${JSON.stringify(value)}::jsonb`,
      );
      nullRemoved.push(field);
    } else if (spec.kind === 'text[]') {
      const arr = Array.isArray(value) ? value.map(String) : [];
      sets.push(pgSql`${pgRaw(`"${spec.column}"`)} = ${arr}::text[]`);
      nullRemoved.push(field);
    } else {
      sets.push(pgSql`${pgRaw(`"${spec.column}"`)} = ${value}`);
      nullRemoved.push(field);
    }
    rawRemoveKeys.push(field);

    if (field === 'countries') {
      sets.push(pgSql`countries_kind = ${value === null ? 'null' : 'array'}`);
      sets.push(pgSql`countries_raw = NULL`);
    } else if (field === 'logo') {
      sets.push(pgSql`logo_raw = NULL`);
    } else if (
      field === 'logo_asset' ||
      field === 'logo_circle_asset' ||
      field === 'banner_asset'
    ) {
      sets.push(pgSql`${pgRaw(`${field}_raw`)} = NULL`);
    }
  }

  if (nullAdded.length > 0 || nullRemoved.length > 0) {
    const added = [...nullAdded];
    const removed = [...nullRemoved];
    sets.push(pgSql`stored_null_keys = (
      SELECT NULLIF(ARRAY(
        SELECT DISTINCT elem FROM (
          SELECT unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
          EXCEPT
          SELECT unnest(${removed}::text[])
          UNION
          SELECT unnest(${added}::text[])
        ) s
        WHERE s.elem IS NOT NULL
      ), '{}'::text[])
    )`);
  }

  if (rawRemoveKeys.length > 0) {
    sets.push(buildBrandExtraStripSetSql(rawRemoveKeys));
  }

  sets.push(pgSql`updated_at = ${nowIso}::timestamptz`);
  return sets;
}

function buildBrandExtraStripSetSql(keys: readonly string[]): PgSqlFragment {
  const removedRaw = [...keys];
  return pgSql`extra = CASE
    WHEN extra IS NULL THEN NULL
    WHEN extra ? '_pg_raw_overrides' THEN NULLIF(
      CASE
        WHEN ((extra->'_pg_raw_overrides') - ${removedRaw}::text[]) = '{}'::jsonb
          THEN extra - '_pg_raw_overrides'
        ELSE jsonb_set(extra, '{_pg_raw_overrides}', (extra->'_pg_raw_overrides') - ${removedRaw}::text[], true)
      END,
      '{}'::jsonb
    )
    ELSE extra
  END`;
}

export function buildBrandMarkerStripSets(
  keys: readonly string[],
): PgSqlFragment[] {
  const removed = [...keys];
  return [
    pgSql`stored_null_keys = (
      SELECT NULLIF(ARRAY(
        SELECT DISTINCT elem FROM (
          SELECT unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
          EXCEPT
          SELECT unnest(${removed}::text[])
        ) s
        WHERE s.elem IS NOT NULL
      ), '{}'::text[])
    )`,
    buildBrandExtraStripSetSql(removed),
  ];
}

export function hydrateBrandRowFromPg(
  row: PgBrandFullRow,
  fields?: readonly string[],
): Record<string, unknown> {
  const decoded = decodeBrandRow(row, fields);
  const want = fields ? new Set(fields) : null;
  for (const [k, def] of Object.entries(BRAND_SCHEMA_DEFAULTS)) {
    if (want && !want.has(k)) continue;
    if (!Object.prototype.hasOwnProperty.call(decoded, k)) {
      decoded[k] = Array.isArray(def) ? [...def] : def;
    }
  }
  for (const assetField of [
    'logo_asset',
    'logo_circle_asset',
    'banner_asset',
  ]) {
    const asset = decoded[assetField];
    if (asset && typeof asset === 'object' && !Array.isArray(asset)) {
      const rec = asset as Record<string, unknown>;
      if (typeof rec.uploaded_at === 'string') {
        const parsed = new Date(rec.uploaded_at);
        if (!Number.isNaN(parsed.getTime())) {
          decoded[assetField] = { ...rec, uploaded_at: parsed };
        }
      }
    }
  }
  if (
    decoded.switched_off &&
    typeof decoded.switched_off === 'object' &&
    !Array.isArray(decoded.switched_off)
  ) {
    const sw = decoded.switched_off as Record<string, unknown>;
    const next: Record<string, unknown> = { ...sw };
    if (typeof sw.at === 'string') {
      const parsedAt = new Date(sw.at);
      if (!Number.isNaN(parsedAt.getTime())) next.at = parsedAt;
    }
    if (Array.isArray(sw.offer_ids)) {
      next.offer_ids = sw.offer_ids.map((id) =>
        typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id)
          ? new Types.ObjectId(id)
          : id,
      );
    }
    decoded.switched_off = next;
  }
  return decoded;
}

export function serializeSwitchOffRecord(
  record: BrandSwitchedOff,
): Record<string, unknown> {
  return {
    reason: record.reason,
    by_id: record.by_id,
    by: record.by,
    at: record.at.toISOString(),
    offer_ids: record.offer_ids.map((id) =>
      requireObjectIdHex(id, 'offer_ids'),
    ),
  };
}

function offerDbColumn(field: string): string {
  if (field === 'createdAt') return 'created_at';
  if (field === 'updatedAt') return 'updated_at';
  return field;
}

export function buildOfferSetFragments(
  patch: Readonly<Record<string, unknown>>,
  nowIso: string,
): PgSqlFragment[] {
  const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];
  const nullAdded: string[] = [];
  const nullRemoved: string[] = ['updatedAt', 'updated_at'];
  const rawRemoveKeys: string[] = ['updatedAt', 'updated_at'];
  let clearSourceNull = false;
  let setSourceNull = false;
  const extraPatches: Array<[string, unknown]> = [];

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const markers =
      key === 'brand_id' || key === 'countries'
        ? undefined
        : OFFER_KIND_RAW_PAIRS[key];
    if (markers) {
      const [kindCol, rawCol] = markers;
      if (kindCol) sets.push(pgSql`${pgRaw(`"${kindCol}"`)} = NULL`);
      if (rawCol) sets.push(pgSql`${pgRaw(`"${rawCol}"`)} = NULL`);
    }
    if (key === 'upsize_max_cap') {
      sets.push(
        pgSql`upsize_max_cap_is_null = ${value === null ? true : null}`,
      );
    }

    if (key === 'brand_id') {
      if (value === null) {
        sets.push(
          pgSql`brand_id = NULL`,
          pgSql`brand_id_kind = 'null'`,
          pgSql`brand_id_raw = NULL`,
        );
        nullAdded.push('brand_id');
      } else {
        const hex = requireObjectIdHex(value, 'brand_id');
        sets.push(
          pgSql`brand_id = ${hex}`,
          pgSql`brand_id_kind = 'objectid'`,
          pgSql`brand_id_raw = NULL`,
        );
        nullRemoved.push('brand_id');
      }
      rawRemoveKeys.push('brand_id');
      continue;
    }

    if (key === 'source') {
      if (value === null) {
        sets.push(pgSql`source = NULL`);
        setSourceNull = true;
        nullAdded.push('source');
      } else {
        sets.push(pgSql`source = ${String(value)}`);
        clearSourceNull = true;
        nullRemoved.push('source');
      }
      rawRemoveKeys.push('source');
      continue;
    }

    if (key === 'merchant_domains') {
      if (value === null) {
        sets.push(pgSql`merchant_domains = NULL`);
        nullAdded.push('merchant_domains');
      } else {
        const domains = (value as unknown[]).map(String);
        sets.push(pgSql`merchant_domains = ${domains}::text[]`);
        nullRemoved.push('merchant_domains');
      }
      rawRemoveKeys.push('merchant_domains');
      continue;
    }

    if (key === 'countries') {
      if (value === null) {
        sets.push(
          pgSql`countries = NULL`,
          pgSql`countries_kind = 'null'`,
          pgSql`countries_raw = NULL`,
        );
        nullAdded.push('countries');
      } else {
        sets.push(
          pgSql`countries = ${String(value)}`,
          pgSql`countries_kind = 'string'`,
          pgSql`countries_raw = NULL`,
        );
        nullRemoved.push('countries');
      }
      rawRemoveKeys.push('countries');
      continue;
    }

    if (key === 'disabled') {
      sets.push(pgSql`disabled_text = NULL`);
    }

    if (OFFER_NUMERIC_FIELDS.has(key)) {
      const col = pgRaw(`"${offerDbColumn(key)}"`);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
        nullAdded.push(key);
      } else {
        sets.push(pgSql`${col} = ${String(Number(value))}`);
        nullRemoved.push(key);
      }
      rawRemoveKeys.push(key);
    } else if (OFFER_BOOL_FIELDS.has(key)) {
      const col = pgRaw(`"${offerDbColumn(key)}"`);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
        nullAdded.push(key);
      } else {
        sets.push(pgSql`${col} = ${Boolean(value)}`);
        nullRemoved.push(key);
      }
      rawRemoveKeys.push(key);
    } else if (OFFER_DATE_FIELDS.has(key)) {
      const col = pgRaw(`"${offerDbColumn(key)}"`);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
        nullAdded.push(key);
      } else {
        const iso =
          value instanceof Date
            ? value.toISOString()
            : new Date(String(value)).toISOString();
        sets.push(pgSql`${col} = ${iso}::timestamptz`);
        nullRemoved.push(key);
      }
      rawRemoveKeys.push(key);
    } else if (OFFER_JSONB_FIELDS.has(key)) {
      const col = pgRaw(`"${offerDbColumn(key)}"`);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
        nullAdded.push(key);
      } else {
        const serialized = JSON.stringify(plainRows([value])[0]);
        sets.push(pgSql`${col} = ${serialized}::jsonb`);
        nullRemoved.push(key);
      }
      rawRemoveKeys.push(key);
    } else if (OFFER_STRING_FIELDS.has(key)) {
      const col = pgRaw(`"${offerDbColumn(key)}"`);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
        nullAdded.push(key);
      } else {
        sets.push(pgSql`${col} = ${String(value)}`);
        nullRemoved.push(key);
      }
      rawRemoveKeys.push(key);
    } else {
      extraPatches.push([key, plainRows([value])[0]]);
    }
  }

  let extraExpr = buildOfferExtraUpdateExpr({
    nullAdded,
    nullRemoved,
    clearSourceNull,
    setSourceNull,
    rawRemoveKeys,
  });
  if (extraPatches.length > 0) {
    const patchJson = JSON.stringify(Object.fromEntries(extraPatches));
    extraExpr = pgSql`NULLIF(COALESCE(${extraExpr}, '{}'::jsonb) || ${patchJson}::jsonb, '{}'::jsonb)`;
  }
  sets.push(pgSql`extra = ${extraExpr}`);

  if (nullAdded.length > 0 || nullRemoved.length > 0) {
    const added = [...nullAdded];
    const removed = [...nullRemoved];
    sets.push(pgSql`stored_null_keys = (
      SELECT NULLIF(ARRAY(
        SELECT DISTINCT elem FROM (
          SELECT unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
          EXCEPT
          SELECT unnest(${removed}::text[])
          UNION
          SELECT unnest(${added}::text[])
        ) s
        WHERE s.elem IS NOT NULL
      ), '{}'::text[])
    )`);
  }

  return sets;
}

export const PRODUCT_IMPORT_SELECT_SQL = pgRaw(`
  id,
  brand_id,
  integration_id,
  external_product_id,
  partner_title,
  partner_description,
  destination_url,
  partner_currency,
  partner_price_amount,
  partner_availability,
  status,
  approved_catalog_product_id,
  reviewed_by,
  to_char(reviewed_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS reviewed_at,
  rejection_reason,
  to_char(partner_last_synced_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS partner_last_synced_at,
  partner_last_sync_state,
  partner_payload_hash,
  to_char(created_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS updated_at
`);

export type PgProductImportSqlRow = {
  id: string;
  brand_id: string;
  integration_id: string;
  external_product_id: string;
  partner_title: string;
  partner_description: string | null;
  destination_url: string | null;
  partner_currency: string | null;
  partner_price_amount: string | number | null;
  partner_availability: string;
  status: string;
  approved_catalog_product_id: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  partner_last_synced_at: string;
  partner_last_sync_state: string;
  partner_payload_hash: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export function decodeProductImportRow(
  row: PgProductImportSqlRow,
): AffiliateProductImport {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    brand_id: new Types.ObjectId(row.brand_id),
    integration_id: new Types.ObjectId(row.integration_id),
    external_product_id: row.external_product_id,
    partner_title: row.partner_title,
    partner_availability: row.partner_availability,
    status: row.status,
    partner_last_synced_at: fromUtcIso(row.partner_last_synced_at)!,
    partner_last_sync_state: row.partner_last_sync_state,
  };
  if (row.partner_description !== null) {
    out.partner_description = row.partner_description;
  }
  if (row.destination_url !== null) out.destination_url = row.destination_url;
  if (row.partner_currency !== null)
    out.partner_currency = row.partner_currency;
  if (row.partner_price_amount !== null) {
    out.partner_price_amount = Number(row.partner_price_amount);
  }
  if (row.approved_catalog_product_id !== null) {
    out.approved_catalog_product_id = new Types.ObjectId(
      row.approved_catalog_product_id,
    );
  }
  if (row.reviewed_by !== null) out.reviewed_by = row.reviewed_by;
  const reviewedAt = fromUtcIso(row.reviewed_at);
  if (reviewedAt !== undefined) out.reviewed_at = reviewedAt;
  if (row.rejection_reason !== null)
    out.rejection_reason = row.rejection_reason;
  if (row.partner_payload_hash !== null) {
    out.partner_payload_hash = row.partner_payload_hash;
  }
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out as unknown as AffiliateProductImport;
}

export const CANDIDATE_OFFER_SELECT_SQL = pgRaw(`
  id,
  source,
  source_kind,
  offer_id,
  offer_id_kind,
  offer_id_raw,
  merchant_id,
  provider_external_id,
  partner_display_name,
  offer_name,
  offer_name_display,
  countries,
  countries_kind,
  preview_url,
  partner_availability,
  ${`to_char(partner_last_synced_at AT TIME ZONE 'UTC', '${BRAND_UTC_FMT}') AS partner_last_synced_at`},
  status,
  disabled,
  disabled_text,
  cashback_allowed,
  commission_store,
  commission_store_kind,
  commission_store_raw,
  product_type,
  stored_null_keys,
  extra
`);

const CANDIDATE_FIELDS = [
  '_id',
  'source',
  'offer_id',
  'merchant_id',
  'provider_external_id',
  'partner_display_name',
  'offer_name',
  'offer_name_display',
  'countries',
  'preview_url',
  'partner_availability',
  'partner_last_synced_at',
  'status',
  'disabled',
  'cashback_allowed',
  'commission_store',
  'product_type',
] as const;

export function decodeCandidateOfferRow(
  row: PgBrandOfferSqlRow,
): Record<string, unknown> {
  const decoded = decodeOfferRowForBrand(row as PgBrandOfferSqlRow, {
    hydrate: false,
  });
  const out: Record<string, unknown> = {};
  for (const key of CANDIDATE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(decoded, key)) {
      out[key] = decoded[key];
    }
  }
  return out;
}

export type BrandTermsInsertParams = {
  id: string;
  scope: string | null;
  effIso: string | null;
  effKind: string | null;
  effRaw: string | null;
  beforeJson: string | null;
  afterJson: string | null;
  actorId: string | null;
  actorIdIsNull: boolean | null;
  actorLabelJson: string | null;
  actorRoleJson: string | null;
  feeRateId: string | null;
  offerRef: string | null;
  offerSource: string | null;
  offerIdNum: string | null;
  offerIdKind: string | null;
  offerIdText: string | null;
  recordedAtIso: string;
  extraJson: string | null;
};

export function encodeBrandTermsInsert(
  record: Readonly<Record<string, unknown>>,
): BrandTermsInsertParams {
  const id =
    record._id !== undefined
      ? requireObjectIdHex(record._id, '_id')
      : newObjectIdHex();
  const eff = record.effective_from;
  let effIso: string | null = null;
  let effKind: string | null = null;
  let effRaw: string | null = null;
  if (Object.prototype.hasOwnProperty.call(record, 'effective_from')) {
    if (eff instanceof Date) {
      effKind = 'date';
      effIso = eff.toISOString();
    } else if (typeof eff === 'string') {
      effKind = 'string';
      effRaw = JSON.stringify(eff);
    } else if (typeof eff === 'number') {
      effKind = 'number';
      effRaw = JSON.stringify(eff);
    } else if (eff === null) {
      effKind = 'null';
    }
  }

  let offerIdNum: string | null = null;
  let offerIdText: string | null = null;
  let offerIdKind: string | null = null;
  if (Object.prototype.hasOwnProperty.call(record, 'offer_id')) {
    if (typeof record.offer_id === 'number') {
      offerIdKind = 'number';
      offerIdNum = String(record.offer_id);
    } else if (typeof record.offer_id === 'string') {
      offerIdKind = 'string';
      offerIdText = record.offer_id;
    } else if (record.offer_id === null) {
      offerIdKind = 'null';
    }
  }

  const nullFields: string[] = [];
  for (const field of [
    'scope',
    'offer_source',
    'offer_ref',
    'before',
    'after',
    'actor_label',
    'actor_role',
    'fee_rate_id',
  ]) {
    if (
      Object.prototype.hasOwnProperty.call(record, field) &&
      record[field] === null
    ) {
      nullFields.push(field);
    }
  }
  const extra: Record<string, unknown> = {};
  if (nullFields.length > 0) extra._pg_null_fields = nullFields;

  return {
    id,
    scope: typeof record.scope === 'string' ? record.scope : null,
    effIso,
    effKind,
    effRaw,
    beforeJson:
      record.before !== undefined && record.before !== null
        ? JSON.stringify(plainRows([record.before])[0])
        : null,
    afterJson:
      record.after !== undefined && record.after !== null
        ? JSON.stringify(plainRows([record.after])[0])
        : null,
    actorId: typeof record.actor_id === 'string' ? record.actor_id : null,
    actorIdIsNull: record.actor_id === null ? true : null,
    actorLabelJson:
      record.actor_label !== undefined && record.actor_label !== null
        ? JSON.stringify(record.actor_label)
        : null,
    actorRoleJson:
      record.actor_role !== undefined && record.actor_role !== null
        ? JSON.stringify(record.actor_role)
        : null,
    feeRateId:
      record.fee_rate_id !== undefined && record.fee_rate_id !== null
        ? requireObjectIdHex(record.fee_rate_id, 'fee_rate_id')
        : null,
    offerRef:
      record.offer_ref !== undefined && record.offer_ref !== null
        ? requireObjectIdHex(record.offer_ref, 'offer_ref')
        : null,
    offerSource:
      typeof record.offer_source === 'string' ? record.offer_source : null,
    offerIdNum,
    offerIdKind,
    offerIdText,
    recordedAtIso: toIsoParam(new Date())!,
    extraJson: Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
  };
}

export type PgGroupingMovingOutSqlRow = {
  id: string;
  country: string | null;
  brand_after: { brand_name?: unknown } | null;
  links: Array<{ before_brand_id?: unknown }> | null;
};

export function decodeGroupingMovingOutRow(
  row: PgGroupingMovingOutSqlRow,
): GroupingMovingOutRow {
  return {
    ...(row.country !== null ? { country: row.country } : {}),
    brand_after: row.brand_after ?? null,
    links: Array.isArray(row.links) ? row.links : [],
  };
}

export function buildStagedImportColumns(
  setFields: Readonly<Record<string, unknown>>,
  nowIso: string,
): {
  partnerTitle: string;
  partnerDescription: string | null;
  destinationUrl: string | null;
  partnerCurrency: string | null;
  partnerPriceAmount: string | null;
  partnerAvailability: string;
  partnerLastSyncedAtIso: string;
  partnerLastSyncState: string;
  partnerPayloadHash: string | null;
  updateSets: PgSqlFragment[];
} {
  const partnerTitle = String(setFields.partner_title ?? '');
  const partnerDescription =
    typeof setFields.partner_description === 'string'
      ? setFields.partner_description
      : null;
  const destinationUrl =
    typeof setFields.destination_url === 'string'
      ? setFields.destination_url
      : null;
  const partnerCurrency =
    typeof setFields.partner_currency === 'string'
      ? setFields.partner_currency
      : null;
  const partnerPriceAmount =
    typeof setFields.partner_price_amount === 'number' ||
    typeof setFields.partner_price_amount === 'string'
      ? String(setFields.partner_price_amount)
      : null;
  const partnerAvailability = String(
    setFields.partner_availability ?? 'unknown',
  );
  const partnerLastSyncedAt =
    setFields.partner_last_synced_at instanceof Date
      ? setFields.partner_last_synced_at
      : setFields.partner_last_synced_at
        ? new Date(String(setFields.partner_last_synced_at))
        : new Date();
  const partnerLastSyncedAtIso = partnerLastSyncedAt.toISOString();
  const partnerLastSyncState = String(
    setFields.partner_last_sync_state ?? 'succeeded',
  );
  const partnerPayloadHash =
    typeof setFields.partner_payload_hash === 'string'
      ? setFields.partner_payload_hash
      : null;

  const updateSets: PgSqlFragment[] = [
    pgSql`updated_at = ${nowIso}::timestamptz`,
  ];
  const entries: Array<[string, PgSqlFragment]> = [
    ['partner_title', pgSql`partner_title = ${partnerTitle}`],
    ['partner_description', pgSql`partner_description = ${partnerDescription}`],
    ['destination_url', pgSql`destination_url = ${destinationUrl}`],
    ['partner_currency', pgSql`partner_currency = ${partnerCurrency}`],
    [
      'partner_price_amount',
      pgSql`partner_price_amount = ${partnerPriceAmount}`,
    ],
    [
      'partner_availability',
      pgSql`partner_availability = ${partnerAvailability}`,
    ],
    [
      'partner_last_synced_at',
      pgSql`partner_last_synced_at = ${partnerLastSyncedAtIso}::timestamptz`,
    ],
    [
      'partner_last_sync_state',
      pgSql`partner_last_sync_state = ${partnerLastSyncState}`,
    ],
    [
      'partner_payload_hash',
      pgSql`partner_payload_hash = ${partnerPayloadHash}`,
    ],
    ['status', pgSql`status = ${String(setFields.status ?? 'pending_review')}`],
  ];
  for (const [key, frag] of entries) {
    if (Object.prototype.hasOwnProperty.call(setFields, key)) {
      updateSets.push(frag);
    }
  }

  return {
    partnerTitle,
    partnerDescription,
    destinationUrl,
    partnerCurrency,
    partnerPriceAmount,
    partnerAvailability,
    partnerLastSyncedAtIso,
    partnerLastSyncState,
    partnerPayloadHash,
    updateSets,
  };
}
