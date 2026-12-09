import { Types } from 'mongoose';

import {
  OFFER_BOOL_FIELDS,
  OFFER_DATE_FIELDS,
  OFFER_JSONB_FIELDS,
  OFFER_NUMERIC_FIELDS,
  OFFER_STRING_FIELDS,
} from 'src/admin/admin-offer-postgres.helpers';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';

import {
  BRAND_FULL_SELECT_SQL,
  decodeBrandRow,
  toObjectIdHex,
  type PgBrandFullRow,
} from '../brand-postgres.helpers';

type Row = Record<string, unknown>;

const KNOWN_BRAND_FIELDS = new Set([
  '_id',
  'brand_name',
  'brand_slug',
  'former_slugs',
  'default_country',
  'is_global',
  'countries',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
  'description',
  'categories',
  'shop_slug',
  'shop_status',
  'shop_visible',
  'fulfillment_owner',
  'support_email',
  'support_url',
  'return_policy',
  'shipping_policy',
  'disabled',
  'route_mode',
  'main_links',
  'program_orders',
  'switched_off',
  'createdAt',
  'updatedAt',
  '__v',
]);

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

function asIsoOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const parsed = new Date(String(v));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export async function seedBrandRowPg(
  db: PgQueryExecutor,
  schema: string,
  doc: Row,
): Promise<void> {
  const brands = pgTable('brands', schema);
  const id =
    doc._id !== undefined
      ? toObjectIdHex(doc._id)
      : new Types.ObjectId().toHexString();

  const cols: PgSqlFragment[] = [pgSql`${pgRaw('id')}`];
  const vals: PgSqlFragment[] = [pgSql`${id}`];
  const storedNullKeys: string[] = [];
  const rawOverrides: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};

  const pushCol = (col: string, val: PgSqlFragment) => {
    cols.push(pgSql`${pgRaw(col)}`);
    vals.push(val);
  };

  const hasCountries = Object.prototype.hasOwnProperty.call(doc, 'countries');
  if (!hasCountries) {
    pushCol('countries_kind', pgSql`'absent'`);
  } else if (doc.countries === null) {
    pushCol('countries_kind', pgSql`'null'`);
    storedNullKeys.push('countries');
  } else if (
    Array.isArray(doc.countries) &&
    doc.countries.every((item) => typeof item === 'string')
  ) {
    pushCol('countries', pgSql`${doc.countries as string[]}::text[]`);
    pushCol('countries_kind', pgSql`'array'`);
  } else if (typeof doc.countries === 'string') {
    pushCol('countries_kind', pgSql`'string'`);
    pushCol('countries_raw', pgSql`${JSON.stringify(doc.countries)}::jsonb`);
  } else {
    pushCol('countries_kind', pgSql`'raw'`);
    pushCol('countries_raw', pgSql`${JSON.stringify(doc.countries)}::jsonb`);
  }

  for (const [k, v] of Object.entries(doc)) {
    if (k === '_id' || k === 'countries' || v === undefined) continue;
    if (k === '__v') {
      if (typeof v === 'number') pushCol('version', pgSql`${v}::integer`);
      continue;
    }
    if (k === 'createdAt') {
      if (v === null) storedNullKeys.push('createdAt');
      else pushCol('created_at', pgSql`${asIsoOrNull(v)}::timestamptz`);
      continue;
    }
    if (k === 'updatedAt') {
      if (v === null) storedNullKeys.push('updatedAt');
      else pushCol('updated_at', pgSql`${asIsoOrNull(v)}::timestamptz`);
      continue;
    }
    if (!KNOWN_BRAND_FIELDS.has(k)) {
      extra[k] = normalizeJsonValue(v);
      continue;
    }
    if (v === null) {
      storedNullKeys.push(k);
      continue;
    }
    if (k === 'former_slugs' || k === 'categories') {
      if (Array.isArray(v)) {
        pushCol(k, pgSql`${v.map(String)}::text[]`);
      } else {
        rawOverrides[k] = normalizeJsonValue(v);
      }
    } else if (k === 'is_global' || k === 'shop_visible' || k === 'disabled') {
      if (typeof v === 'boolean') pushCol(k, pgSql`${v}`);
      else rawOverrides[k] = normalizeJsonValue(v);
    } else if (
      k === 'logo_asset' ||
      k === 'logo_circle_asset' ||
      k === 'banner_asset'
    ) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        pushCol(k, pgSql`${JSON.stringify(normalizeJsonValue(v))}::jsonb`);
      } else {
        pushCol(
          `${k}_raw`,
          pgSql`${JSON.stringify(normalizeJsonValue(v))}::jsonb`,
        );
      }
    } else if (
      k === 'main_links' ||
      k === 'program_orders' ||
      k === 'switched_off'
    ) {
      pushCol(k, pgSql`${JSON.stringify(normalizeJsonValue(v))}::jsonb`);
    } else if (typeof v === 'string') {
      pushCol(k, pgSql`${v}`);
    } else {
      rawOverrides[k] = normalizeJsonValue(v);
    }
  }

  if (storedNullKeys.length > 0) {
    pushCol('stored_null_keys', pgSql`${storedNullKeys}::text[]`);
  }
  if (Object.keys(rawOverrides).length > 0) {
    extra._pg_raw_overrides = rawOverrides;
  }
  if (Object.keys(extra).length > 0) {
    pushCol('extra', pgSql`${JSON.stringify(extra)}::jsonb`);
  }

  await db.execute(pgSql`
    INSERT INTO ${brands} (${pgJoin(cols, ', ')})
    VALUES (${pgJoin(vals, ', ')})
  `);
}

export async function readAllBrandRowsPg(
  db: PgQueryExecutor,
  schema: string,
): Promise<Record<string, unknown>[]> {
  const brands = pgTable('brands', schema);
  const rows = await db.query<PgBrandFullRow>(pgSql`
    SELECT ${BRAND_FULL_SELECT_SQL}
    FROM ${brands}
    ORDER BY id COLLATE "C" ASC
  `);
  return rows.map((row) => decodeBrandRow(row));
}

export async function seedProgramRowPg(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const offers = pgTable('offers', schema);
  const id =
    row._id !== undefined
      ? toObjectIdHex(row._id)
      : new Types.ObjectId().toHexString();
  const cols: PgSqlFragment[] = [pgSql`${pgRaw('id')}`];
  const vals: PgSqlFragment[] = [pgSql`${id}`];
  const nullFields: string[] = [];
  const rawOverrides: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};

  const pushCol = (col: string, val: PgSqlFragment) => {
    cols.push(pgSql`${pgRaw(col)}`);
    vals.push(val);
  };

  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || v === undefined) continue;
    if (k === '__v') {
      if (typeof v === 'number') pushCol('version', pgSql`${v}::integer`);
      continue;
    }
    if (k === 'createdAt') {
      if (v === null) nullFields.push('createdAt');
      else pushCol('created_at', pgSql`${asIsoOrNull(v)}::timestamptz`);
    } else if (k === 'updatedAt') {
      if (v === null) nullFields.push('updatedAt');
      else pushCol('updated_at', pgSql`${asIsoOrNull(v)}::timestamptz`);
    } else if (k === 'source') {
      if (v === null) {
        extra._pg_source_is_null = true;
        nullFields.push('source');
      } else {
        pushCol('source', pgSql`${String(v)}`);
      }
    } else if (k === 'disabled') {
      if (v === null) nullFields.push('disabled');
      else if (typeof v === 'boolean') pushCol('disabled', pgSql`${v}`);
      else pushCol('disabled_text', pgSql`${String(v)}`);
    } else if (k === 'brand_id') {
      if (v === null) nullFields.push('brand_id');
      else if (v instanceof Types.ObjectId) {
        pushCol('brand_id', pgSql`${v.toHexString().toLowerCase()}`);
        pushCol('brand_id_kind', pgSql`'objectid'`);
      } else if (typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v)) {
        pushCol('brand_id', pgSql`${v.toLowerCase()}`);
        pushCol('brand_id_kind', pgSql`'string'`);
      } else {
        pushCol('brand_id_kind', pgSql`'raw'`);
        pushCol('brand_id_raw', pgSql`${JSON.stringify(v)}::jsonb`);
      }
    } else if (k === 'merchant_domains') {
      if (v === null) nullFields.push('merchant_domains');
      else
        pushCol(
          'merchant_domains',
          pgSql`${(v as unknown[]).map(String)}::text[]`,
        );
    } else if (k === 'offer_id' && typeof v === 'string') {
      pushCol('offer_id_kind', pgSql`'raw'`);
      pushCol('offer_id_raw', pgSql`${JSON.stringify(v)}::jsonb`);
    } else if (OFFER_NUMERIC_FIELDS.has(k)) {
      if (v === null) {
        nullFields.push(k);
      } else if (typeof v === 'number') {
        if (
          k === 'offer_id' ||
          k === 'merchant_id' ||
          k === 'provider_offer_id' ||
          k === 'provider_merchant_id' ||
          k === 'manual_policy_reserved_by_offer_id' ||
          k === 'tracking_hop_remap_previous_offer_id' ||
          k === 'tracking_hop_remap_next_offer_id' ||
          k === 'tracking_relink_from_offer_id' ||
          k === 'tracking_relink_to_offer_id'
        ) {
          pushCol(k, pgSql`${String(v)}::bigint`);
        } else if (
          k === 'is_require_approval' ||
          k === 'extra_store_sort' ||
          k === 'tracking_hop_status' ||
          k === 'consecutive_mint_failures'
        ) {
          pushCol(k, pgSql`${v}::integer`);
        } else {
          pushCol(k, pgSql`${String(v)}::numeric`);
        }
      } else {
        rawOverrides[k] = plainRows([v])[0];
      }
    } else if (OFFER_BOOL_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else if (typeof v === 'boolean') pushCol(k, pgSql`${v}`);
      else rawOverrides[k] = plainRows([v])[0];
    } else if (OFFER_DATE_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else pushCol(k, pgSql`${asIsoOrNull(v)}::timestamptz`);
    } else if (OFFER_JSONB_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else pushCol(k, pgSql`${JSON.stringify(plainRows([v])[0])}::jsonb`);
    } else if (OFFER_STRING_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else if (typeof v === 'string') pushCol(k, pgSql`${v}`);
      else rawOverrides[k] = plainRows([v])[0];
    } else {
      extra[k] = plainRows([v])[0];
    }
  }

  // Fix numeric column value pushed above: let's avoid placeholder trick by checking in clean helper!
  if (nullFields.length > 0) {
    extra._pg_null_fields = nullFields;
    pushCol('stored_null_keys', pgSql`${nullFields}::text[]`);
  }
  if (Object.keys(rawOverrides).length > 0) {
    extra._pg_raw_overrides = rawOverrides;
  }
  if (Object.keys(extra).length > 0) {
    pushCol('extra', pgSql`${JSON.stringify(extra)}::jsonb`);
  }

  await db.execute(pgSql`
    INSERT INTO ${offers} (${pgJoin(cols, ', ')})
    VALUES (${pgJoin(vals, ', ')})
  `);
}

export async function seedFeeRateRowPg(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const feeRates = pgTable('fee_rates', schema);
  const id =
    row._id !== undefined
      ? toObjectIdHex(row._id)
      : new Types.ObjectId().toHexString();

  const hasSystem = Object.prototype.hasOwnProperty.call(row, 'system');
  const systemStored = hasSystem ? true : null;
  let systemNum: string | null = null;
  let systemKind: string | null = null;
  let systemRaw: string | null = null;

  if (hasSystem) {
    if (row.system === null) {
      systemKind = 'null';
    } else if (typeof row.system === 'number') {
      systemNum = String(row.system);
      systemKind = 'number';
    } else {
      systemKind = 'text';
      systemRaw = String(row.system);
    }
  }

  await db.execute(pgSql`
    INSERT INTO ${feeRates} (
      id,
      system,
      system_stored,
      system_kind,
      system_raw
    )
    VALUES (
      ${id},
      ${systemNum}::numeric,
      ${systemStored},
      ${systemKind},
      ${systemRaw}
    )
  `);
}

export async function seedBrandRouteRowPg(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const routes = pgTable('brand_routes', schema);
  const id =
    row._id !== undefined
      ? toObjectIdHex(row._id)
      : new Types.ObjectId().toHexString();
  const brandId = toObjectIdHex(row.brand_id, 'brand_id');
  const integrationId = toObjectIdHex(row.integration_id, 'integration_id');
  const createdAt = asIsoOrNull(row.createdAt);
  const updatedAt = asIsoOrNull(row.updatedAt);

  await db.execute(pgSql`
    INSERT INTO ${routes} (
      id,
      brand_id,
      integration_id,
      country,
      priority,
      enabled,
      created_at,
      updated_at
    )
    VALUES (
      ${id},
      ${brandId},
      ${integrationId},
      ${String(row.country)},
      ${typeof row.priority === 'number' ? row.priority : null}::double precision,
      ${typeof row.enabled === 'boolean' ? row.enabled : null},
      ${createdAt}::timestamptz,
      ${updatedAt}::timestamptz
    )
  `);
}
