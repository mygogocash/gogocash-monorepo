import type { ClientSession } from 'mongoose';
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
  pgDirectExecutorOf,
} from 'src/data-access/postgres/pg-sql';

import {
  CatalogProductsPort,
  type AdminProductsQuery,
  type CatalogProductRow,
  type InventoryReservationItem,
  type NewCatalogProduct,
  type ProductUpdateAtVersion,
  type PublishedProductByIdQuery,
  type PublishedProductQuery,
  type PublishedProductsQuery,
} from './catalog-products.port';
import type { CatalogProductVariant } from './schemas/catalog-product.schema';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const VALID_STATUSES = new Set(['draft', 'published', 'archived']);

const PRODUCT_COLUMNS = pgRaw(
  `id, title, slug, description, brand_id, offer_id, shop_slug,
   default_sku, price_amount::double precision AS price_amount, currency,
   inventory_quantity, reserved_quantity, images, variants, tags, status,
   ${utcCol('published_at')}, ${utcCol('scheduled_start_at')},
   ${utcCol('scheduled_end_at')}, seo_title, seo_description,
   created_by, updated_by,
   ${utcCol('created_at')}, ${utcCol('updated_at')},
   version, extra`,
);

type ProductSqlRow = {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  brand_id: string;
  offer_id: string | null;
  shop_slug: string | null;
  default_sku: string;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  reserved_quantity: number;
  images: string[];
  variants: CatalogProductVariant[];
  tags: string[];
  status: string;
  published_at: string | null;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  seo_title: string | null;
  seo_description: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
  extra: Record<string, unknown> | null;
};

type ExtraMeta = {
  absent: Set<string>;
  nulls: Set<string>;
  legacy: Record<string, unknown>;
};

const KNOWN_COLUMNS = new Set([
  '_id',
  'title',
  'slug',
  'description',
  'brand_id',
  'offer_id',
  'shop_slug',
  'default_sku',
  'price_amount',
  'currency',
  'inventory_quantity',
  'reserved_quantity',
  'images',
  'variants',
  'tags',
  'status',
  'published_at',
  'scheduled_start_at',
  'scheduled_end_at',
  'seo_title',
  'seo_description',
  'created_by',
  'updated_by',
  'createdAt',
  'updatedAt',
  '__v',
]);

const SCHEMA_OPTIONAL_KEYS = [
  'description',
  'offer_id',
  'shop_slug',
  'inventory_quantity',
  'reserved_quantity',
  'images',
  'variants',
  'tags',
  'status',
  'published_at',
  'scheduled_start_at',
  'scheduled_end_at',
  'seo_title',
  'seo_description',
  'created_by',
  'updated_by',
  'createdAt',
  'updatedAt',
  '__v',
] as const;

function parseExtra(raw: Record<string, unknown> | null): ExtraMeta {
  const absent = new Set<string>();
  const nulls = new Set<string>();
  const legacy: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object') {
    return { absent, nulls, legacy };
  }
  if (Array.isArray(raw.__absent_keys)) {
    for (const k of raw.__absent_keys) {
      if (typeof k === 'string') absent.add(k);
    }
  }
  if (Array.isArray(raw.__null_keys)) {
    for (const k of raw.__null_keys) {
      if (typeof k === 'string') nulls.add(k);
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__absent_keys' || k === '__null_keys') continue;
    legacy[k] = v;
  }
  return { absent, nulls, legacy };
}

function serializeExtra(meta: ExtraMeta): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...meta.legacy };
  if (meta.absent.size > 0) {
    out.__absent_keys = [...meta.absent];
  }
  if (meta.nulls.size > 0) {
    out.__null_keys = [...meta.nulls];
  }
  return Object.keys(out).length > 0 ? out : null;
}

function toRow(r: ProductSqlRow): CatalogProductRow {
  const meta = parseExtra(r.extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(r.id),
    title: r.title,
    slug: r.slug,
  };

  const setOpt = (key: string, val: unknown) => {
    if (meta.absent.has(key)) return;
    if (meta.nulls.has(key)) {
      out[key] = null;
      return;
    }
    if (val !== null && val !== undefined) {
      out[key] = val;
    }
  };

  setOpt('description', r.description);
  out.brand_id = new Types.ObjectId(r.brand_id);
  setOpt('offer_id', r.offer_id ? new Types.ObjectId(r.offer_id) : null);
  setOpt('shop_slug', r.shop_slug);
  out.default_sku = r.default_sku;
  out.price_amount = r.price_amount;
  out.currency = r.currency;
  setOpt('inventory_quantity', r.inventory_quantity);
  setOpt('reserved_quantity', r.reserved_quantity);
  setOpt('images', r.images);
  setOpt('variants', r.variants);
  setOpt('tags', r.tags);
  setOpt('status', r.status);
  setOpt('published_at', r.published_at ? new Date(r.published_at) : null);
  setOpt(
    'scheduled_start_at',
    r.scheduled_start_at ? new Date(r.scheduled_start_at) : null,
  );
  setOpt(
    'scheduled_end_at',
    r.scheduled_end_at ? new Date(r.scheduled_end_at) : null,
  );
  setOpt('seo_title', r.seo_title);
  setOpt('seo_description', r.seo_description);
  setOpt('created_by', r.created_by);
  setOpt('updated_by', r.updated_by);
  setOpt('createdAt', r.created_at ? new Date(r.created_at) : null);
  setOpt('updatedAt', r.updated_at ? new Date(r.updated_at) : null);
  setOpt('__v', r.version);

  for (const [k, v] of Object.entries(meta.legacy)) {
    out[k] = v;
  }

  return out as unknown as CatalogProductRow;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toObjectId(value: unknown, label: string): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  const s = String(value ?? '');
  if (!/^[0-9a-f]{24}$/i.test(s)) {
    throw new Error(`Invalid ${label} ObjectId: ${s}`);
  }
  return new Types.ObjectId(s);
}

function requireTrimmedString(
  val: unknown,
  field: string,
  maxLength?: number,
): string {
  if (typeof val !== 'string') {
    throw new Error(`CatalogProduct validation failed: ${field} is required`);
  }
  const trimmed = val.trim();
  if (!trimmed) {
    throw new Error(`CatalogProduct validation failed: ${field} is required`);
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new Error(
      `CatalogProduct validation failed: ${field} exceeds ${maxLength} chars`,
    );
  }
  return trimmed;
}

function optionalTrimmedString(
  val: unknown,
  field: string,
  maxLength?: number,
): string | undefined {
  if (val === undefined || val === null) return undefined;
  const trimmed = String(val).trim();
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new Error(
      `CatalogProduct validation failed: ${field} exceeds ${maxLength} chars`,
    );
  }
  return trimmed;
}

function normalizeVariant(raw: Record<string, unknown>): CatalogProductVariant {
  const sku = requireTrimmedString(raw.sku, 'variants.sku');
  const priceAmount = Number(raw.price_amount);
  if (!Number.isFinite(priceAmount) || priceAmount < 0) {
    throw new Error(
      'CatalogProduct validation failed: variants.price_amount must be >= 0',
    );
  }
  const currency = requireTrimmedString(
    raw.currency,
    'variants.currency',
  ).toUpperCase();
  if (currency.length !== 3) {
    throw new Error(
      'CatalogProduct validation failed: variants.currency must be 3 chars',
    );
  }
  const inv =
    raw.inventory_quantity === undefined ? 0 : Number(raw.inventory_quantity);
  const res =
    raw.reserved_quantity === undefined ? 0 : Number(raw.reserved_quantity);
  if (!Number.isFinite(inv) || inv < 0 || !Number.isFinite(res) || res < 0) {
    throw new Error(
      'CatalogProduct validation failed: variant quantities must be >= 0',
    );
  }
  const variant: CatalogProductVariant = {
    sku,
    ...(raw.title !== undefined && raw.title !== null
      ? { title: String(raw.title).trim() }
      : {}),
    attributes:
      raw.attributes && typeof raw.attributes === 'object'
        ? { ...(raw.attributes as Record<string, string>) }
        : {},
    price_amount: priceAmount,
    currency,
    inventory_quantity: inv,
    reserved_quantity: res,
    active: raw.active === undefined ? true : Boolean(raw.active),
    ...(raw.image_url !== undefined && raw.image_url !== null
      ? { image_url: String(raw.image_url).trim() }
      : {}),
  };
  return variant;
}

function toDateOrUndefined(val: unknown): Date | undefined {
  if (val === undefined || val === null) return undefined;
  const d = val instanceof Date ? val : new Date(String(val));
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date value: ${String(val)}`);
  }
  return d;
}

function publishedWhere(now: Date): PgSqlFragment {
  const nowIso = now.toISOString();
  return pgSql`
    status = 'published'
    AND (extra IS NULL OR NOT (COALESCE(extra->'__absent_keys', '[]'::jsonb) ? 'status'))
    AND (
      (scheduled_start_at IS NULL AND (extra IS NULL OR NOT (COALESCE(extra->'__null_keys', '[]'::jsonb) ? 'scheduled_start_at')))
      OR scheduled_start_at <= ${nowIso}::timestamptz
    )
    AND (
      (scheduled_end_at IS NULL AND (extra IS NULL OR NOT (COALESCE(extra->'__null_keys', '[]'::jsonb) ? 'scheduled_end_at')))
      OR scheduled_end_at >= ${nowIso}::timestamptz
    )
  `;
}

/**
 * Direct-`pg` `CatalogProductsPort` adapter backed by `catalog_products`.
 */
export class PostgresCatalogProductsAdapter extends CatalogProductsPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('catalog_products', schema);
  }

  private resolveExecutor(session?: ClientSession | null): PgQueryExecutor {
    if (!session) return this.db;
    const candidate = session as unknown as { query?: unknown };
    if (typeof candidate.query === 'function') {
      return toPgExecutor(candidate as unknown as PgConnection);
    }
    try {
      return pgDirectExecutorOf(
        session as unknown as Parameters<typeof pgDirectExecutorOf>[0],
      );
    } catch {
      return this.db;
    }
  }

  async listPublished(
    query: PublishedProductsQuery,
  ): Promise<CatalogProductRow[]> {
    const conditions: PgSqlFragment[] = [publishedWhere(query.now)];
    if (query.shopSlug !== undefined) {
      conditions.push(pgSql`shop_slug = ${query.shopSlug}`);
    }
    if (query.search !== undefined) {
      conditions.push(
        pgSql`title ILIKE ${`%${escapeLike(query.search.trim())}%`} ESCAPE '\\'`,
      );
    }

    const rows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY published_at DESC NULLS LAST, created_at DESC NULLS LAST
      LIMIT ${query.limit}
    `);
    return rows.map(toRow);
  }

  async findPublishedBySlug(
    query: PublishedProductQuery,
  ): Promise<CatalogProductRow | null> {
    const rows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE ${publishedWhere(query.now)}
        AND slug = ${query.slug}
      LIMIT 1
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async findPublishedById(
    query: PublishedProductByIdQuery,
  ): Promise<CatalogProductRow | null> {
    const id = query.id.toHexString();
    const rows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE ${publishedWhere(query.now)}
        AND id = ${id}
      LIMIT 1
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async listForAdmin(query: AdminProductsQuery): Promise<CatalogProductRow[]> {
    const conditions: PgSqlFragment[] = [pgSql`TRUE`];
    if (query.shopSlug !== undefined) {
      conditions.push(pgSql`shop_slug = ${query.shopSlug}`);
    }
    if (query.search !== undefined) {
      conditions.push(
        pgSql`title ILIKE ${`%${escapeLike(query.search.trim())}%`} ESCAPE '\\'`,
      );
    }
    if (query.brandIds !== undefined) {
      if (query.brandIds.length === 0) {
        return [];
      }
      const brandHexes = query.brandIds.map((b) => b.toHexString());
      conditions.push(pgSql`brand_id = ANY(${brandHexes}::text[])`);
    }

    const rows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY updated_at DESC NULLS LAST
      LIMIT ${query.limit}
    `);
    return rows.map(toRow);
  }

  async create(
    fields: NewCatalogProduct,
    session: ClientSession | null,
  ): Promise<CatalogProductRow> {
    const raw = fields as Record<string, unknown>;
    const title = requireTrimmedString(raw.title, 'title', 160);
    const slug = requireTrimmedString(raw.slug, 'slug').toLowerCase();
    const description = optionalTrimmedString(
      raw.description,
      'description',
      2000,
    );
    const brandId = toObjectId(raw.brand_id, 'brand_id');
    const offerId =
      raw.offer_id !== undefined && raw.offer_id !== null
        ? toObjectId(raw.offer_id, 'offer_id')
        : undefined;
    const shopSlug = optionalTrimmedString(raw.shop_slug, 'shop_slug');
    const defaultSku = requireTrimmedString(raw.default_sku, 'default_sku');
    const priceAmount = Number(raw.price_amount);
    if (!Number.isFinite(priceAmount) || priceAmount < 0) {
      throw new Error(
        'CatalogProduct validation failed: price_amount must be >= 0',
      );
    }
    const currency = requireTrimmedString(
      raw.currency,
      'currency',
    ).toUpperCase();
    if (currency.length !== 3) {
      throw new Error(
        'CatalogProduct validation failed: currency must be 3 chars',
      );
    }
    const inventoryQty =
      raw.inventory_quantity === undefined ? 0 : Number(raw.inventory_quantity);
    const reservedQty =
      raw.reserved_quantity === undefined ? 0 : Number(raw.reserved_quantity);
    if (
      !Number.isFinite(inventoryQty) ||
      inventoryQty < 0 ||
      !Number.isFinite(reservedQty) ||
      reservedQty < 0
    ) {
      throw new Error(
        'CatalogProduct validation failed: inventory quantities must be >= 0',
      );
    }
    const images = Array.isArray(raw.images)
      ? raw.images.map((s) => String(s))
      : [];
    const variants = Array.isArray(raw.variants)
      ? raw.variants.map((v) => normalizeVariant(v as Record<string, unknown>))
      : [];
    const tags = Array.isArray(raw.tags) ? raw.tags.map((s) => String(s)) : [];
    const status = raw.status === undefined ? 'draft' : String(raw.status);
    if (!VALID_STATUSES.has(status)) {
      throw new Error(
        `CatalogProduct validation failed: invalid status ${status}`,
      );
    }
    const publishedAt = toDateOrUndefined(raw.published_at);
    const scheduledStartAt = toDateOrUndefined(raw.scheduled_start_at);
    const scheduledEndAt = toDateOrUndefined(raw.scheduled_end_at);
    const seoTitle = optionalTrimmedString(raw.seo_title, 'seo_title', 80);
    const seoDescription = optionalTrimmedString(
      raw.seo_description,
      'seo_description',
      180,
    );
    const createdBy = optionalTrimmedString(raw.created_by, 'created_by');
    const updatedBy = optionalTrimmedString(raw.updated_by, 'updated_by');

    const _id = new Types.ObjectId();
    const now = new Date();
    const nowIso = now.toISOString();

    const absent = new Set<string>();
    const nulls = new Set<string>();
    if (description === undefined) absent.add('description');
    if (offerId === undefined) absent.add('offer_id');
    if (shopSlug === undefined) absent.add('shop_slug');
    if (publishedAt === undefined) absent.add('published_at');
    if (scheduledStartAt === undefined) absent.add('scheduled_start_at');
    if (scheduledEndAt === undefined) absent.add('scheduled_end_at');
    if (seoTitle === undefined) absent.add('seo_title');
    if (seoDescription === undefined) absent.add('seo_description');
    if (createdBy === undefined) absent.add('created_by');
    if (updatedBy === undefined) absent.add('updated_by');

    const extra = serializeExtra({ absent, nulls, legacy: {} });
    const exec = this.resolveExecutor(session);

    await exec.query(pgSql`
      INSERT INTO ${this.table} (
        id, title, slug, description, brand_id, offer_id, shop_slug,
        default_sku, price_amount, currency, inventory_quantity, reserved_quantity,
        images, variants, tags, status,
        published_at, scheduled_start_at, scheduled_end_at,
        seo_title, seo_description, created_by, updated_by,
        created_at, updated_at, version, extra
      ) VALUES (
        ${_id.toHexString()}, ${title}, ${slug}, ${description ?? null},
        ${brandId.toHexString()}, ${offerId?.toHexString() ?? null}, ${shopSlug ?? null},
        ${defaultSku}, ${priceAmount}, ${currency}, ${inventoryQty}, ${reservedQty},
        ${images}::text[], ${JSON.stringify(variants)}::jsonb, ${tags}::text[], ${status},
        ${publishedAt?.toISOString() ?? null}::timestamptz,
        ${scheduledStartAt?.toISOString() ?? null}::timestamptz,
        ${scheduledEndAt?.toISOString() ?? null}::timestamptz,
        ${seoTitle ?? null}, ${seoDescription ?? null},
        ${createdBy ?? null}, ${updatedBy ?? null},
        ${nowIso}::timestamptz, ${nowIso}::timestamptz, ${0},
        ${extra ? JSON.stringify(extra) : null}::jsonb
      )
    `);

    const variantsInFields = Object.prototype.hasOwnProperty.call(
      raw,
      'variants',
    );
    const created: Record<string, unknown> = {
      title,
      slug,
      ...(description !== undefined ? { description } : {}),
      brand_id: brandId,
      ...(offerId !== undefined ? { offer_id: offerId } : {}),
      ...(shopSlug !== undefined ? { shop_slug: shopSlug } : {}),
      default_sku: defaultSku,
      price_amount: priceAmount,
      currency,
      inventory_quantity: inventoryQty,
      reserved_quantity: reservedQty,
      images,
      ...(variantsInFields ? { variants } : {}),
      tags,
      status,
      ...(publishedAt !== undefined ? { published_at: publishedAt } : {}),
      ...(scheduledStartAt !== undefined
        ? { scheduled_start_at: scheduledStartAt }
        : {}),
      ...(scheduledEndAt !== undefined
        ? { scheduled_end_at: scheduledEndAt }
        : {}),
      ...(seoTitle !== undefined ? { seo_title: seoTitle } : {}),
      ...(seoDescription !== undefined
        ? { seo_description: seoDescription }
        : {}),
      ...(createdBy !== undefined ? { created_by: createdBy } : {}),
      ...(updatedBy !== undefined ? { updated_by: updatedBy } : {}),
      _id,
      ...(!variantsInFields ? { variants } : {}),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };

    return created as unknown as CatalogProductRow;
  }

  async findById(id: Types.ObjectId): Promise<CatalogProductRow | null> {
    const rows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE id = ${id.toHexString()}
      LIMIT 1
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async updateAtVersion(
    update: ProductUpdateAtVersion,
  ): Promise<CatalogProductRow | null> {
    const id = update.id.toHexString();
    const whereParts: PgSqlFragment[] = [pgSql`id = ${id}`];
    if (update.expectedUpdatedAt) {
      whereParts.push(
        pgSql`updated_at = ${update.expectedUpdatedAt.toISOString()}::timestamptz`,
      );
    }

    const existingRows = await this.db.query<ProductSqlRow>(pgSql`
      SELECT ${PRODUCT_COLUMNS}
      FROM ${this.table}
      WHERE ${pgJoin(whereParts, ' AND ')}
      LIMIT 1
    `);
    const existing = existingRows[0];
    if (!existing) return null;

    const meta = parseExtra(existing.extra);
    const sets: PgSqlFragment[] = [];
    const nowIso = new Date().toISOString();

    for (const [key, val] of Object.entries(update.set)) {
      if (val === undefined) continue;
      if (!KNOWN_COLUMNS.has(key)) {
        meta.legacy[key] = val;
        continue;
      }

      meta.absent.delete(key);
      if (val === null) {
        meta.nulls.add(key);
      } else {
        meta.nulls.delete(key);
      }

      switch (key) {
        case 'title':
          sets.push(pgSql`title = ${String(val)}`);
          break;
        case 'slug':
          sets.push(pgSql`slug = ${String(val)}`);
          break;
        case 'description':
          sets.push(pgSql`description = ${val === null ? null : String(val)}`);
          break;
        case 'brand_id':
          sets.push(
            pgSql`brand_id = ${toObjectId(val, 'brand_id').toHexString()}`,
          );
          break;
        case 'offer_id':
          sets.push(
            pgSql`offer_id = ${val === null ? null : toObjectId(val, 'offer_id').toHexString()}`,
          );
          break;
        case 'shop_slug':
          sets.push(pgSql`shop_slug = ${val === null ? null : String(val)}`);
          break;
        case 'default_sku':
          sets.push(pgSql`default_sku = ${String(val)}`);
          break;
        case 'price_amount':
          sets.push(pgSql`price_amount = ${Number(val)}`);
          break;
        case 'currency':
          sets.push(pgSql`currency = ${String(val)}`);
          break;
        case 'inventory_quantity':
          sets.push(pgSql`inventory_quantity = ${Number(val)}`);
          break;
        case 'reserved_quantity':
          sets.push(pgSql`reserved_quantity = ${Number(val)}`);
          break;
        case 'images':
          sets.push(pgSql`images = ${(val as string[]).map(String)}::text[]`);
          break;
        case 'variants':
          sets.push(pgSql`variants = ${JSON.stringify(val)}::jsonb`);
          break;
        case 'tags':
          sets.push(pgSql`tags = ${(val as string[]).map(String)}::text[]`);
          break;
        case 'status':
          sets.push(pgSql`status = ${String(val)}`);
          break;
        case 'published_at':
          sets.push(
            pgSql`published_at = ${val === null ? null : toDateOrUndefined(val)!.toISOString()}::timestamptz`,
          );
          break;
        case 'scheduled_start_at':
          sets.push(
            pgSql`scheduled_start_at = ${val === null ? null : toDateOrUndefined(val)!.toISOString()}::timestamptz`,
          );
          break;
        case 'scheduled_end_at':
          sets.push(
            pgSql`scheduled_end_at = ${val === null ? null : toDateOrUndefined(val)!.toISOString()}::timestamptz`,
          );
          break;
        case 'seo_title':
          sets.push(pgSql`seo_title = ${val === null ? null : String(val)}`);
          break;
        case 'seo_description':
          sets.push(
            pgSql`seo_description = ${val === null ? null : String(val)}`,
          );
          break;
        case 'created_by':
          sets.push(pgSql`created_by = ${val === null ? null : String(val)}`);
          break;
        case 'updated_by':
          sets.push(pgSql`updated_by = ${val === null ? null : String(val)}`);
          break;
      }
    }

    meta.absent.delete('updatedAt');
    meta.nulls.delete('updatedAt');
    sets.push(pgSql`updated_at = ${nowIso}::timestamptz`);

    const nextExtra = serializeExtra(meta);
    sets.push(
      pgSql`extra = ${nextExtra ? JSON.stringify(nextExtra) : null}::jsonb`,
    );

    const rows = await this.db.query<ProductSqlRow>(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE ${pgJoin(whereParts, ' AND ')}
      RETURNING ${PRODUCT_COLUMNS}
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async isSlugTaken(
    slug: string,
    exceptId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean> {
    const exec = this.resolveExecutor(session);
    const whereParts: PgSqlFragment[] = [pgSql`slug = ${slug}`];
    if (exceptId) {
      whereParts.push(pgSql`id <> ${exceptId.toHexString()}`);
    }
    const rows = await exec.query<{ one: number }>(pgSql`
      SELECT 1 AS one
      FROM ${this.table}
      WHERE ${pgJoin(whereParts, ' AND ')}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async reserveInventoryItem(item: InventoryReservationItem): Promise<boolean> {
    const id = toObjectId(item.product_id, 'product id').toHexString();
    const sku = item.variant_sku;
    const qty = item.quantity;
    const now = new Date();

    const variantRows = await this.db.query<{ one: number }>(pgSql`
      UPDATE ${this.table}
      SET variants = (
        SELECT jsonb_agg(
          CASE
            WHEN elem->>'sku' = ${sku}
              AND COALESCE((elem->>'active')::boolean, true)
            THEN jsonb_set(
              elem,
              '{reserved_quantity}',
              to_jsonb(COALESCE((elem->>'reserved_quantity')::int, 0) + ${qty})
            )
            ELSE elem
          END
        )
        FROM jsonb_array_elements(variants) AS elem
      )
      WHERE id = ${id}
        AND ${publishedWhere(now)}
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(variants) AS v
          WHERE v->>'sku' = ${sku}
            AND COALESCE((v->>'active')::boolean, true)
            AND (
              COALESCE((v->>'inventory_quantity')::int, 0)
              - COALESCE((v->>'reserved_quantity')::int, 0)
            ) >= ${qty}
        )
      RETURNING 1 AS one
    `);
    if (variantRows.length > 0) return true;

    const defaultRows = await this.db.query<{ one: number }>(pgSql`
      UPDATE ${this.table}
      SET reserved_quantity = reserved_quantity + ${qty}
      WHERE id = ${id}
        AND default_sku = ${sku}
        AND ${publishedWhere(now)}
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(variants) AS v
          WHERE v->>'sku' = ${sku}
            AND COALESCE((v->>'active')::boolean, true)
        )
        AND (inventory_quantity - reserved_quantity) >= ${qty}
      RETURNING 1 AS one
    `);
    return defaultRows.length > 0;
  }

  async commitReservedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void> {
    const id = item.product_id.toHexString();
    const sku = item.variant_sku;
    const qty = item.quantity;

    const variantRows = await this.db.query<{ one: number }>(pgSql`
      UPDATE ${this.table}
      SET variants = (
        SELECT jsonb_agg(
          CASE
            WHEN elem->>'sku' = ${sku}
            THEN jsonb_set(
              jsonb_set(
                elem,
                '{inventory_quantity}',
                to_jsonb(COALESCE((elem->>'inventory_quantity')::int, 0) - ${qty})
              ),
              '{reserved_quantity}',
              to_jsonb(COALESCE((elem->>'reserved_quantity')::int, 0) - ${qty})
            )
            ELSE elem
          END
        )
        FROM jsonb_array_elements(variants) AS elem
      )
      WHERE id = ${id}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(variants) AS v WHERE v->>'sku' = ${sku}
        )
      RETURNING 1 AS one
    `);
    if (variantRows.length > 0) return;

    await this.db.query(pgSql`
      UPDATE ${this.table}
      SET inventory_quantity = inventory_quantity - ${qty},
          reserved_quantity = reserved_quantity - ${qty}
      WHERE id = ${id}
        AND default_sku = ${sku}
    `);
  }

  async releaseReservedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void> {
    const id = item.product_id.toHexString();
    const sku = item.variant_sku;
    const qty = item.quantity;

    const variantRows = await this.db.query<{ one: number }>(pgSql`
      UPDATE ${this.table}
      SET variants = (
        SELECT jsonb_agg(
          CASE
            WHEN elem->>'sku' = ${sku}
            THEN jsonb_set(
              elem,
              '{reserved_quantity}',
              to_jsonb(COALESCE((elem->>'reserved_quantity')::int, 0) - ${qty})
            )
            ELSE elem
          END
        )
        FROM jsonb_array_elements(variants) AS elem
      )
      WHERE id = ${id}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(variants) AS v WHERE v->>'sku' = ${sku}
        )
      RETURNING 1 AS one
    `);
    if (variantRows.length > 0) return;

    await this.db.query(pgSql`
      UPDATE ${this.table}
      SET reserved_quantity = reserved_quantity - ${qty}
      WHERE id = ${id}
        AND default_sku = ${sku}
    `);
  }

  async restoreCommittedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void> {
    const id = item.product_id.toHexString();
    const sku = item.variant_sku;
    const qty = item.quantity;

    const variantRows = await this.db.query<{ one: number }>(pgSql`
      UPDATE ${this.table}
      SET variants = (
        SELECT jsonb_agg(
          CASE
            WHEN elem->>'sku' = ${sku}
            THEN jsonb_set(
              elem,
              '{inventory_quantity}',
              to_jsonb(COALESCE((elem->>'inventory_quantity')::int, 0) + ${qty})
            )
            ELSE elem
          END
        )
        FROM jsonb_array_elements(variants) AS elem
      )
      WHERE id = ${id}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(variants) AS v WHERE v->>'sku' = ${sku}
        )
      RETURNING 1 AS one
    `);
    if (variantRows.length > 0) return;

    await this.db.query(pgSql`
      UPDATE ${this.table}
      SET inventory_quantity = inventory_quantity + ${qty}
      WHERE id = ${id}
        AND default_sku = ${sku}
    `);
  }
}

export { SCHEMA_OPTIONAL_KEYS as CATALOG_PRODUCT_OPTIONAL_KEYS };
