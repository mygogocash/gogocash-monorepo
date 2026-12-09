import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CatalogBannersPort,
  type AdminBannersQuery,
  type CatalogBannerChanges,
  type CatalogBannerRow,
  type NewCatalogBanner,
  type PublishedBannersQuery,
} from './catalog-banners.port';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const VALID_PLACEMENTS = new Set([
  'home_hero',
  'home_grid',
  'shop_list',
  'product_detail',
  'modal',
]);
const VALID_DEVICES = new Set(['all', 'mobile', 'tablet', 'desktop']);
const VALID_CTA_TYPES = new Set(['none', 'shop', 'product', 'offer', 'url']);
const VALID_STATUSES = new Set(['draft', 'published', 'archived']);

const BANNER_COLUMNS = pgRaw(
  `id, title, subtitle, image_url, image_alt, placement, locale, device,
   cta_type, cta_value, priority, status,
   ${utcCol('starts_at')}, ${utcCol('ends_at')},
   created_by, updated_by,
   ${utcCol('created_at')}, ${utcCol('updated_at')},
   version, extra`,
);

type BannerSqlRow = {
  id: string;
  title: string;
  subtitle: string | null;
  image_url: string;
  image_alt: string | null;
  placement: string;
  locale: string;
  device: string;
  cta_type: string;
  cta_value: string | null;
  priority: number;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
  extra: Record<string, unknown> | null;
};

function mapBannerRow(row: BannerSqlRow): CatalogBannerRow {
  const extra = row.extra ?? {};
  const absentKeys = new Set(
    Array.isArray(extra.__absent_keys) ? (extra.__absent_keys as string[]) : [],
  );
  const nullKeys = new Set(
    Array.isArray(extra.__null_keys) ? (extra.__null_keys as string[]) : [],
  );

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  const put = (key: string, val: unknown) => {
    if (absentKeys.has(key)) return;
    if (val !== null && val !== undefined) {
      out[key] = val;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  put('title', row.title);
  put('subtitle', row.subtitle);
  put('image_url', row.image_url);
  put('image_alt', row.image_alt);
  put('placement', row.placement);
  put('locale', row.locale);
  put('device', row.device);
  put('cta_type', row.cta_type);
  put('cta_value', row.cta_value);
  put('priority', row.priority);
  put('status', row.status);
  put('starts_at', row.starts_at !== null ? new Date(row.starts_at) : null);
  put('ends_at', row.ends_at !== null ? new Date(row.ends_at) : null);
  put('created_by', row.created_by);
  put('updated_by', row.updated_by);

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__absent_keys' || k === '__null_keys') continue;
    out[k] = v;
  }

  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  } else if (nullKeys.has('createdAt')) {
    out.createdAt = null;
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  } else if (nullKeys.has('updatedAt')) {
    out.updatedAt = null;
  }
  if (row.version !== null && !absentKeys.has('__v')) {
    out.__v = row.version;
  }

  return out as unknown as CatalogBannerRow;
}

function requiredTrimmed(
  value: unknown,
  field: string,
  maxLen?: number,
): string {
  if (typeof value !== 'string') {
    throw new Error(`CatalogBanner validation failed: ${field} is required`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`CatalogBanner validation failed: ${field} is required`);
  }
  if (maxLen !== undefined && trimmed.length > maxLen) {
    throw new Error(
      `CatalogBanner validation failed: ${field} exceeds ${maxLen} chars`,
    );
  }
  return trimmed;
}

function optionalTrimmed(
  value: unknown,
  field: string,
  maxLen?: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`CatalogBanner validation failed: ${field} must be text`);
  }
  const trimmed = value.trim();
  if (maxLen !== undefined && trimmed.length > maxLen) {
    throw new Error(
      `CatalogBanner validation failed: ${field} exceeds ${maxLen} chars`,
    );
  }
  return trimmed;
}

/**
 * Direct-`pg` PostgreSQL adapter for `CatalogBannersPort`
 * (`0058_catalog_and_growth_tables.sql` `catalog_banners`).
 */
export class PostgresCatalogBannersAdapter extends CatalogBannersPort {
  private readonly db: PgQueryExecutor;
  private readonly bannersTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.bannersTable = pgTable('catalog_banners', schema);
  }

  async listPublished(
    query: PublishedBannersQuery,
  ): Promise<CatalogBannerRow[]> {
    const nowIso = query.now.toISOString();
    const placementClause = query.placement
      ? pgSql`AND placement = ${query.placement} AND (extra IS NULL OR NOT (COALESCE(extra->'__absent_keys', '[]'::jsonb) ? 'placement'))`
      : pgSql``;
    const localeClause = query.locale
      ? pgSql`AND locale IN ('all', ${query.locale}) AND (extra IS NULL OR NOT (COALESCE(extra->'__absent_keys', '[]'::jsonb) ? 'locale'))`
      : pgSql``;

    const rows = await this.db.query<BannerSqlRow>(pgSql`
      SELECT ${BANNER_COLUMNS}
      FROM ${this.bannersTable}
      WHERE status = 'published'
        AND (extra IS NULL OR NOT (COALESCE(extra->'__absent_keys', '[]'::jsonb) ? 'status'))
        AND (
          (starts_at IS NULL AND (extra IS NULL OR NOT (COALESCE(extra->'__null_keys', '[]'::jsonb) ? 'starts_at')))
          OR starts_at <= ${nowIso}::timestamptz
        )
        AND (
          (ends_at IS NULL AND (extra IS NULL OR NOT (COALESCE(extra->'__null_keys', '[]'::jsonb) ? 'ends_at')))
          OR ends_at >= ${nowIso}::timestamptz
        )
        ${placementClause}
        ${localeClause}
      ORDER BY priority DESC, created_at DESC
      LIMIT ${query.limit}
    `);

    return rows.map(mapBannerRow);
  }

  async listForAdmin(query: AdminBannersQuery): Promise<CatalogBannerRow[]> {
    const placementClause = query.placement
      ? pgSql`WHERE placement = ${query.placement}`
      : pgSql``;

    const rows = await this.db.query<BannerSqlRow>(pgSql`
      SELECT ${BANNER_COLUMNS}
      FROM ${this.bannersTable}
      ${placementClause}
      ORDER BY updated_at DESC
      LIMIT ${query.limit}
    `);

    return rows.map(mapBannerRow);
  }

  async create(banner: NewCatalogBanner): Promise<CatalogBannerRow> {
    const title = requiredTrimmed(banner.title, 'title', 140);
    const subtitle = optionalTrimmed(banner.subtitle, 'subtitle', 280);
    const imageUrl = requiredTrimmed(banner.image_url, 'image_url');
    const imageAlt = optionalTrimmed(banner.image_alt, 'image_alt');

    if (
      typeof banner.placement !== 'string' ||
      !VALID_PLACEMENTS.has(banner.placement)
    ) {
      throw new Error('CatalogBanner validation failed: invalid placement');
    }
    const placement = banner.placement;

    const locale =
      banner.locale === undefined
        ? 'all'
        : requiredTrimmed(banner.locale, 'locale');

    const device = banner.device ?? 'all';
    if (typeof device !== 'string' || !VALID_DEVICES.has(device)) {
      throw new Error('CatalogBanner validation failed: invalid device');
    }

    const ctaType = banner.cta_type ?? 'none';
    if (typeof ctaType !== 'string' || !VALID_CTA_TYPES.has(ctaType)) {
      throw new Error('CatalogBanner validation failed: invalid cta_type');
    }

    const ctaValue = optionalTrimmed(banner.cta_value, 'cta_value');

    const priority = banner.priority ?? 0;
    if (
      typeof priority !== 'number' ||
      !Number.isFinite(priority) ||
      priority < 0
    ) {
      throw new Error('CatalogBanner validation failed: invalid priority');
    }

    const status = banner.status ?? 'draft';
    if (typeof status !== 'string' || !VALID_STATUSES.has(status)) {
      throw new Error('CatalogBanner validation failed: invalid status');
    }

    const startsAt =
      banner.starts_at instanceof Date ? banner.starts_at.toISOString() : null;
    const endsAt =
      banner.ends_at instanceof Date ? banner.ends_at.toISOString() : null;
    const createdBy = optionalTrimmed(banner.created_by, 'created_by');
    const updatedBy = optionalTrimmed(banner.updated_by, 'updated_by');

    const id = new Types.ObjectId().toHexString();
    const now = new Date();
    const stamp = now.toISOString();

    const rows = await this.db.query<BannerSqlRow>(pgSql`
      INSERT INTO ${this.bannersTable} (
        id, title, subtitle, image_url, image_alt, placement, locale, device,
        cta_type, cta_value, priority, status, starts_at, ends_at,
        created_by, updated_by, created_at, updated_at, version
      ) VALUES (
        ${id}, ${title}, ${subtitle}, ${imageUrl}, ${imageAlt},
        ${placement}, ${locale}, ${device}, ${ctaType}, ${ctaValue},
        ${Math.trunc(priority)}, ${status},
        ${startsAt}::timestamptz, ${endsAt}::timestamptz,
        ${createdBy}, ${updatedBy},
        ${stamp}::timestamptz, ${stamp}::timestamptz, 0
      )
      RETURNING ${BANNER_COLUMNS}
    `);

    return mapBannerRow(rows[0]!);
  }

  async update(
    id: Types.ObjectId,
    changes: CatalogBannerChanges,
  ): Promise<CatalogBannerRow | null> {
    const idHex = id.toHexString();
    const now = new Date().toISOString();

    const current = await this.db.queryOne<BannerSqlRow>(pgSql`
      SELECT ${BANNER_COLUMNS}
      FROM ${this.bannersTable}
      WHERE id = ${idHex}
    `);
    if (!current) return null;

    const next = { ...current };
    const nextExtra: Record<string, unknown> = { ...(current.extra ?? {}) };
    const absentSet = new Set<string>(
      Array.isArray(nextExtra.__absent_keys)
        ? (nextExtra.__absent_keys as string[])
        : [],
    );
    const nullSet = new Set<string>(
      Array.isArray(nextExtra.__null_keys)
        ? (nextExtra.__null_keys as string[])
        : [],
    );

    for (const [key, val] of Object.entries(changes)) {
      if (val === undefined) continue;
      absentSet.delete(key);
      if (val === null) {
        nullSet.add(key);
      } else {
        nullSet.delete(key);
      }

      if (key === 'title') next.title = String(val);
      else if (key === 'subtitle') next.subtitle = val as string | null;
      else if (key === 'image_url') next.image_url = String(val);
      else if (key === 'image_alt') next.image_alt = val as string | null;
      else if (key === 'placement') next.placement = String(val);
      else if (key === 'locale') next.locale = String(val);
      else if (key === 'device') next.device = String(val);
      else if (key === 'cta_type') next.cta_type = String(val);
      else if (key === 'cta_value') next.cta_value = val as string | null;
      else if (key === 'priority') next.priority = Number(val);
      else if (key === 'status') next.status = String(val);
      else if (key === 'starts_at')
        next.starts_at =
          val instanceof Date ? val.toISOString() : (val as string | null);
      else if (key === 'ends_at')
        next.ends_at =
          val instanceof Date ? val.toISOString() : (val as string | null);
      else if (key === 'created_by') next.created_by = val as string | null;
      else if (key === 'updated_by') next.updated_by = val as string | null;
      else nextExtra[key] = val;
    }

    if (absentSet.size > 0) nextExtra.__absent_keys = [...absentSet];
    else delete nextExtra.__absent_keys;
    if (nullSet.size > 0) nextExtra.__null_keys = [...nullSet];
    else delete nextExtra.__null_keys;

    const extraJson =
      Object.keys(nextExtra).length > 0 ? JSON.stringify(nextExtra) : null;

    const rows = await this.db.query<BannerSqlRow>(pgSql`
      UPDATE ${this.bannersTable}
      SET title = ${next.title},
          subtitle = ${next.subtitle},
          image_url = ${next.image_url},
          image_alt = ${next.image_alt},
          placement = ${next.placement},
          locale = ${next.locale},
          device = ${next.device},
          cta_type = ${next.cta_type},
          cta_value = ${next.cta_value},
          priority = ${next.priority},
          status = ${next.status},
          starts_at = ${next.starts_at}::timestamptz,
          ends_at = ${next.ends_at}::timestamptz,
          created_by = ${next.created_by},
          updated_by = ${next.updated_by},
          updated_at = ${now}::timestamptz,
          extra = ${extraJson}::jsonb
      WHERE id = ${idHex}
      RETURNING ${BANNER_COLUMNS}
    `);

    return rows[0] ? mapBannerRow(rows[0]) : null;
  }
}
