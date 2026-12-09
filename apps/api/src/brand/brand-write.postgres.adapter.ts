import { Types } from 'mongoose';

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
import type { PgBrandRow } from 'src/data-access/postgres/repos/pg-brands.repo';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  type BrandMediaFields,
  type BrandShopFields,
  BrandWritePort,
  type NewBrandFields,
  type StoredBrandRow,
} from './brand-write.port';

/**
 * Thrown when `createBrand` or `setBrandMedia` receives a field value that
 * `BrandSchema` / `CategoryMediaAssetSchema` refuses.
 */
export class BrandSchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrandSchemaValidationError';
  }
}

const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const SCHEMA_DEFAULTS = {
  is_global: false,
  categories: [] as string[],
  shop_status: 'draft' as const,
  shop_visible: false,
  fulfillment_owner: 'gogocash' as const,
  disabled: false,
  route_mode: 'legacy' as const,
};

const TRIMMED_STRINGS = new Set([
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

const LOWERCASED_STRINGS = new Set(['brand_slug', 'shop_slug']);

const SHOP_STATUSES = new Set(['draft', 'published', 'archived']);
const FULFILLMENT_OWNERS = new Set(['gogocash']);
const ROUTE_MODES = new Set(['legacy', 'route-priority']);
const MEDIA_PROVIDERS = new Set(['r2', 'legacy-unverified']);
const MEDIA_OWNERSHIPS = new Set(['command-owned', 'legacy-unverified']);

type BrandColumnKind = 'scalar' | 'text[]' | 'jsonb';

const WRITABLE_COLUMNS: ReadonlyArray<{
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

type BrandSelectRow = PgBrandRow & {
  created_at_iso: string | null;
  updated_at_iso: string | null;
};

const SELECT_BRAND_COLS_UTC = pgRaw(
  [
    ...WRITABLE_COLUMNS.map((c) => `"${c.column}"`),
    '"id"',
    `to_char("created_at" AT TIME ZONE 'UTC', '${UTC_FMT}') AS "created_at_iso"`,
    `to_char("updated_at" AT TIME ZONE 'UTC', '${UTC_FMT}') AS "updated_at_iso"`,
  ].join(', '),
);

function objectIdHexOf(value: unknown, field: string): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new BrandSchemaValidationError(
    `Cast to ObjectId failed for ${field}: "${String(value)}"`,
  );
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

function validateMediaAsset(field: string, value: unknown): void {
  if (value === null) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BrandSchemaValidationError(`${field} must be an object`);
  }
  const asset = value as Record<string, unknown>;
  if (
    typeof asset.provider !== 'string' ||
    !MEDIA_PROVIDERS.has(asset.provider)
  ) {
    throw new BrandSchemaValidationError(`${field}.provider is invalid`);
  }
  if (
    typeof asset.ownership !== 'string' ||
    !MEDIA_OWNERSHIPS.has(asset.ownership)
  ) {
    throw new BrandSchemaValidationError(`${field}.ownership is invalid`);
  }
  if (typeof asset.url !== 'string' || asset.url.length === 0) {
    throw new BrandSchemaValidationError(`${field}.url is required`);
  }
  if (asset.uploaded_at !== undefined && asset.uploaded_at !== null) {
    const d =
      asset.uploaded_at instanceof Date
        ? asset.uploaded_at
        : new Date(String(asset.uploaded_at));
    if (Number.isNaN(d.getTime())) {
      throw new BrandSchemaValidationError(`${field}.uploaded_at is invalid`);
    }
  }
}

function castFieldValue(field: string, raw: unknown): unknown {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw === 'string' && TRIMMED_STRINGS.has(field)) {
    const trimmed = raw.trim();
    return LOWERCASED_STRINGS.has(field) ? trimmed.toLowerCase() : trimmed;
  }
  if (
    field === 'main_links' ||
    field === 'program_orders' ||
    field === 'switched_off'
  ) {
    return normalizeJsonValue(raw);
  }
  if (
    field === 'logo_asset' ||
    field === 'logo_circle_asset' ||
    field === 'banner_asset'
  ) {
    return normalizeJsonValue(raw);
  }
  return raw;
}

function validateFields(
  fields: Readonly<Record<string, unknown>>,
  requireBrandIdentity: boolean,
): void {
  if (requireBrandIdentity) {
    for (const req of ['brand_name', 'brand_slug'] as const) {
      const val = fields[req];
      if (typeof val !== 'string' || val.trim().length === 0) {
        throw new BrandSchemaValidationError(`${req} is required`);
      }
    }
  }
  if (
    fields.shop_status !== undefined &&
    fields.shop_status !== null &&
    (typeof fields.shop_status !== 'string' ||
      !SHOP_STATUSES.has(fields.shop_status))
  ) {
    throw new BrandSchemaValidationError('shop_status is invalid');
  }
  if (
    fields.fulfillment_owner !== undefined &&
    fields.fulfillment_owner !== null &&
    (typeof fields.fulfillment_owner !== 'string' ||
      !FULFILLMENT_OWNERS.has(fields.fulfillment_owner))
  ) {
    throw new BrandSchemaValidationError('fulfillment_owner is invalid');
  }
  if (
    fields.route_mode !== undefined &&
    fields.route_mode !== null &&
    (typeof fields.route_mode !== 'string' ||
      !ROUTE_MODES.has(fields.route_mode))
  ) {
    throw new BrandSchemaValidationError('route_mode is invalid');
  }
  for (const assetField of [
    'logo_asset',
    'logo_circle_asset',
    'banner_asset',
  ] as const) {
    if (
      Object.prototype.hasOwnProperty.call(fields, assetField) &&
      fields[assetField] !== undefined
    ) {
      validateMediaAsset(assetField, fields[assetField]);
    }
  }
}

function encodeColumn(kind: BrandColumnKind, value: unknown): PgSqlFragment {
  if (value === undefined || value === null) return pgSql`${null}`;
  if (kind === 'jsonb') return pgSql`${JSON.stringify(value)}::jsonb`;
  if (kind === 'text[]') return pgSql`${value}::text[]`;
  return pgSql`${value}`;
}

function hydrateAsset(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.uploaded_at === 'string') {
    const parsed = new Date(record.uploaded_at);
    if (!Number.isNaN(parsed.getTime())) {
      return { ...record, uploaded_at: parsed };
    }
  }
  return record;
}

function rowToStoredBrand(
  row: BrandSelectRow,
  includeSchemaDefaults: boolean,
): StoredBrandRow {
  const out: Record<string, unknown> = {};
  if (includeSchemaDefaults) {
    Object.assign(out, {
      ...SCHEMA_DEFAULTS,
      categories: [...SCHEMA_DEFAULTS.categories],
    });
  }
  out._id = new Types.ObjectId(row.id);

  for (const spec of WRITABLE_COLUMNS) {
    const val = row[spec.column];
    if (val === null || val === undefined) continue;
    if (
      spec.column === 'logo_asset' ||
      spec.column === 'logo_circle_asset' ||
      spec.column === 'banner_asset'
    ) {
      out[spec.field] = hydrateAsset(val);
    } else {
      out[spec.field] = val;
    }
  }

  if (row.created_at_iso !== null) {
    out.createdAt = new Date(row.created_at_iso);
  }
  if (row.updated_at_iso !== null) {
    out.updatedAt = new Date(row.updated_at_iso);
  }
  return out as unknown as StoredBrandRow;
}

/**
 * `BrandWritePort` on PostgreSQL through direct `pg` (`pg-sql.ts`, `0032_brands.sql`).
 * Does not catch `23505` unique violations so `createBrand` and `setShopFields`
 * surface the store's own duplicate error outside a transaction and
 * `DirectPgTransactionAdapter.run` converts them to `DuplicateKeyError` inside one.
 */
export class PostgresBrandWriteAdapter extends BrandWritePort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('brands', schema);
  }

  async createBrand(
    fields: NewBrandFields,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRow> {
    validateFields(fields, true);
    const id =
      fields._id !== undefined
        ? objectIdHexOf(fields._id, '_id')
        : new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();

    const cols: string[] = ['"id"'];
    const vals: PgSqlFragment[] = [pgSql`${id}`];

    for (const spec of WRITABLE_COLUMNS) {
      const hasOwn =
        Object.prototype.hasOwnProperty.call(fields, spec.field) &&
        fields[spec.field] !== undefined;
      let value: unknown;
      if (hasOwn) {
        value = castFieldValue(spec.field, fields[spec.field]);
      } else if (
        Object.prototype.hasOwnProperty.call(SCHEMA_DEFAULTS, spec.field)
      ) {
        const def = SCHEMA_DEFAULTS[spec.field as keyof typeof SCHEMA_DEFAULTS];
        value = Array.isArray(def) ? [...def] : def;
      } else {
        continue;
      }
      cols.push(`"${spec.column}"`);
      vals.push(encodeColumn(spec.kind, value));
    }

    cols.push('"created_at"', '"updated_at"');
    vals.push(pgSql`${nowIso}::timestamptz`, pgSql`${nowIso}::timestamptz`);

    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const inserted = await exec.queryOne<BrandSelectRow>(
      pgSql`INSERT INTO ${this.table} (${pgRaw(cols.join(', '))})
        VALUES (${pgJoin(vals, ', ')})
        RETURNING ${SELECT_BRAND_COLS_UTC}`,
    );
    if (!inserted) {
      throw new Error('createBrand INSERT returned no row');
    }
    return rowToStoredBrand(inserted, true);
  }

  async setBrandMedia(
    brandId: Types.ObjectId,
    fields: BrandMediaFields,
    tx: TransactionToken,
  ): Promise<StoredBrandRow | null> {
    validateFields(fields, false);
    const exec = postgresExecutorOf(tx);
    return this.updateBrandRow(exec, brandId, fields, true);
  }

  async setShopFields(
    brandId: Types.ObjectId,
    fields: BrandShopFields,
  ): Promise<StoredBrandRow | null> {
    return this.updateBrandRow(this.db, brandId, fields, false);
  }

  async committedBrand(
    brandId: Types.ObjectId,
  ): Promise<StoredBrandRow | null> {
    const id = objectIdHexOf(brandId, 'brandId');
    const row = await this.db.queryOne<BrandSelectRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS_UTC}
        FROM ${this.table}
        WHERE id = ${id}`,
    );
    return row ? rowToStoredBrand(row, true) : null;
  }

  private async updateBrandRow(
    exec: PgQueryExecutor,
    brandId: Types.ObjectId,
    fields: Readonly<Record<string, unknown>>,
    includeSchemaDefaults: boolean,
  ): Promise<StoredBrandRow | null> {
    const id = objectIdHexOf(brandId, 'brandId');
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [];

    for (const spec of WRITABLE_COLUMNS) {
      if (!Object.prototype.hasOwnProperty.call(fields, spec.field)) continue;
      const raw = fields[spec.field];
      if (raw === undefined) continue;
      const value = castFieldValue(spec.field, raw);
      sets.push(
        pgSql`${pgRaw(`"${spec.column}"`)} = ${encodeColumn(spec.kind, value)}`,
      );
    }
    sets.push(pgSql`"updated_at" = ${nowIso}::timestamptz`);

    const updated = await exec.queryOne<BrandSelectRow>(
      pgSql`UPDATE ${this.table}
        SET ${pgJoin(sets, ', ')}
        WHERE id = ${id}
        RETURNING ${SELECT_BRAND_COLS_UTC}`,
    );
    return updated ? rowToStoredBrand(updated, includeSchemaDefaults) : null;
  }
}
