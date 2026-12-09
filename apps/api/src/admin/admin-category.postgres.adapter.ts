import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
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
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CATEGORY_ICON_KEYS } from 'src/offer/schemas/category.schema';

import {
  AdminCategoryPort,
  type CategoryRow,
  type LegacyCategoryEdit,
  type LegacyCategorySave,
} from './admin-category.port';

/** 24 hex characters. MongoDB's ObjectId cast accepts either case, then stores lower. */
const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const ICON_KEY_SET = new Set<string>(CATEGORY_ICON_KEYS);
const LIFECYCLE_SET = new Set<string>(['active', 'retired', 'purging']);

/**
 * Instants are formatted as UTC `Z` text with `to_char` and parsed via `new Date`
 * so reads produce identical instants in UTC and Asia/Bangkok.
 * `image` and `banner` are selected via `::text` so SQL `NULL` (missing field)
 * stays distinct from `'null'::jsonb` (stored `null`).
 */
const SELECT_COLS = pgRaw(
  `id, name, name_normalized, name_normalized_kind,
   icon_key, icon_key_kind,
   lifecycle_status, lifecycle_status_kind,
   revision, revision_text, revision_kind,
   to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS retired_at,
   retired_at_kind,
   to_char(purge_after AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS purge_after,
   purge_after_text, purge_after_kind,
   image::text AS image_text,
   banner::text AS banner_text,
   image_asset, banner_asset,
   sort_order, sort_order_kind,
   extra,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`,
);

type CategorySqlRow = {
  id: string;
  name: string | null;
  name_normalized: string | null;
  name_normalized_kind: string | null;
  icon_key: string | null;
  icon_key_kind: string | null;
  lifecycle_status: string | null;
  lifecycle_status_kind: string | null;
  revision: number | null;
  revision_text: string | null;
  revision_kind: string | null;
  retired_at: string | null;
  retired_at_kind: string | null;
  purge_after: string | null;
  purge_after_text: string | null;
  purge_after_kind: string | null;
  image_text: string | null;
  banner_text: string | null;
  image_asset: unknown;
  banner_asset: unknown;
  sort_order: number | null;
  sort_order_kind: string | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

function requireObjectIdHex(id: string): string {
  if (!OBJECT_ID_HEX.test(id)) {
    throw Object.assign(
      new Error(`Cast to ObjectId failed for value "${id}" (type string)`),
      { name: 'CastError' },
    );
  }
  return id.toLowerCase();
}

function parseRevisionNumber(revision: unknown): number {
  if (typeof revision === 'number') {
    if (Number.isFinite(revision)) return revision;
  } else if (typeof revision === 'string' && revision.trim() !== '') {
    const parsed = Number(revision);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw Object.assign(
    new Error(
      `Cast to Number failed for value "${String(revision)}" at path "revision"`,
    ),
    { name: 'CastError' },
  );
}

function reviveMediaAsset(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = { ...(value as Record<string, unknown>) };
  if (typeof record.uploaded_at === 'string') {
    const parsed = new Date(record.uploaded_at);
    if (!Number.isNaN(parsed.getTime())) {
      record.uploaded_at = parsed;
    }
  }
  return record;
}

function mapCategoryRow(
  row: CategorySqlRow,
  applySchema: boolean,
): CategoryRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.name !== null) {
    out.name = row.name;
  }
  if (row.name_normalized_kind === 'null') {
    out.name_normalized = null;
  } else if (row.name_normalized_kind === 'string') {
    out.name_normalized = row.name_normalized;
  }
  if (row.icon_key_kind !== null && row.icon_key !== null) {
    out.icon_key = row.icon_key;
  }
  if (row.lifecycle_status_kind === 'null') {
    out.lifecycle_status = null;
  } else if (row.lifecycle_status_kind !== null) {
    out.lifecycle_status = row.lifecycle_status;
  } else if (applySchema) {
    out.lifecycle_status = 'active';
  }
  if (row.revision_kind === 'number' || row.revision_kind === 'raw') {
    out.revision = Number(row.revision);
  } else if (row.revision_kind === 'string' && row.revision_text !== null) {
    if (applySchema) {
      const cast = Number(row.revision_text);
      out.revision = Number.isFinite(cast) ? cast : row.revision_text;
    } else {
      out.revision = row.revision_text;
    }
  } else if (applySchema) {
    out.revision = 1;
  }
  if (row.retired_at_kind === 'null') {
    out.retired_at = null;
  } else if (row.retired_at_kind === 'date' && row.retired_at !== null) {
    out.retired_at = new Date(row.retired_at);
  }
  if (row.purge_after_kind === 'null') {
    out.purge_after = null;
  } else if (row.purge_after_kind === 'date' && row.purge_after !== null) {
    out.purge_after = new Date(row.purge_after);
  } else if (row.purge_after_kind === 'text' && row.purge_after_text !== null) {
    if (applySchema) {
      const parsed = new Date(row.purge_after_text);
      out.purge_after = Number.isNaN(parsed.getTime())
        ? row.purge_after_text
        : parsed;
    } else {
      out.purge_after = row.purge_after_text;
    }
  }
  if (row.image_text !== null) {
    const parsed: unknown = JSON.parse(row.image_text);
    out.image = applySchema && parsed !== null ? String(parsed) : parsed;
  }
  const imageAsset = reviveMediaAsset(row.image_asset);
  if (imageAsset !== null) {
    out.image_asset = imageAsset;
  }
  if (row.banner_text !== null) {
    const parsed: unknown = JSON.parse(row.banner_text);
    out.banner = applySchema && parsed !== null ? String(parsed) : parsed;
  }
  const bannerAsset = reviveMediaAsset(row.banner_asset);
  if (bannerAsset !== null) {
    out.banner_asset = bannerAsset;
  }
  if (row.sort_order_kind === 'null') {
    out.sort_order = null;
  } else if (row.sort_order_kind === 'number' && row.sort_order !== null) {
    out.sort_order = Number(row.sort_order);
  }
  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  return out as CategoryRow;
}

function toJsonbStringOrNull(value: unknown): string {
  return value === null ? 'null' : JSON.stringify(String(value));
}

function buildRevisionSetClauses(
  set: Readonly<Record<string, unknown>>,
): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if (
    Object.prototype.hasOwnProperty.call(set, 'name') &&
    set.name !== undefined
  ) {
    const val = set.name === null ? null : String(set.name);
    clauses.push(pgSql`name = ${val}`);
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'name_normalized') &&
    set.name_normalized !== undefined
  ) {
    if (set.name_normalized === null) {
      clauses.push(
        pgSql`name_normalized = NULL, name_normalized_kind = 'null'`,
      );
    } else {
      clauses.push(
        pgSql`name_normalized = ${String(set.name_normalized)}, name_normalized_kind = 'string'`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'icon_key') &&
    set.icon_key !== undefined &&
    set.icon_key !== null
  ) {
    const val = String(set.icon_key);
    const kind = ICON_KEY_SET.has(val) ? 'enum' : 'raw';
    clauses.push(pgSql`icon_key = ${val}, icon_key_kind = ${kind}`);
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'lifecycle_status') &&
    set.lifecycle_status !== undefined
  ) {
    if (set.lifecycle_status === null) {
      clauses.push(
        pgSql`lifecycle_status = NULL, lifecycle_status_kind = 'null'`,
      );
    } else {
      const val = String(set.lifecycle_status);
      const kind = LIFECYCLE_SET.has(val) ? 'enum' : 'raw';
      clauses.push(
        pgSql`lifecycle_status = ${val}, lifecycle_status_kind = ${kind}`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'retired_at') &&
    set.retired_at !== undefined
  ) {
    if (set.retired_at === null) {
      clauses.push(pgSql`retired_at = NULL, retired_at_kind = 'null'`);
    } else {
      const iso =
        set.retired_at instanceof Date
          ? set.retired_at.toISOString()
          : new Date(String(set.retired_at)).toISOString();
      clauses.push(
        pgSql`retired_at = ${iso}::timestamptz, retired_at_kind = 'date'`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'purge_after') &&
    set.purge_after !== undefined
  ) {
    if (set.purge_after === null) {
      clauses.push(
        pgSql`purge_after = NULL, purge_after_text = NULL, purge_after_kind = 'null'`,
      );
    } else if (set.purge_after instanceof Date) {
      clauses.push(
        pgSql`purge_after = ${set.purge_after.toISOString()}::timestamptz, purge_after_text = NULL, purge_after_kind = 'date'`,
      );
    } else {
      clauses.push(
        pgSql`purge_after = NULL, purge_after_text = ${String(set.purge_after)}, purge_after_kind = 'text'`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'image') &&
    set.image !== undefined
  ) {
    clauses.push(pgSql`image = ${toJsonbStringOrNull(set.image)}::jsonb`);
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'banner') &&
    set.banner !== undefined
  ) {
    clauses.push(pgSql`banner = ${toJsonbStringOrNull(set.banner)}::jsonb`);
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'image_asset') &&
    set.image_asset !== undefined
  ) {
    if (set.image_asset === null) {
      clauses.push(pgSql`image_asset = NULL`);
    } else {
      clauses.push(
        pgSql`image_asset = ${JSON.stringify(set.image_asset)}::jsonb`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'banner_asset') &&
    set.banner_asset !== undefined
  ) {
    if (set.banner_asset === null) {
      clauses.push(pgSql`banner_asset = NULL`);
    } else {
      clauses.push(
        pgSql`banner_asset = ${JSON.stringify(set.banner_asset)}::jsonb`,
      );
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, 'sort_order') &&
    set.sort_order !== undefined
  ) {
    if (set.sort_order === null) {
      clauses.push(pgSql`sort_order = NULL, sort_order_kind = 'null'`);
    } else {
      clauses.push(
        pgSql`sort_order = ${String(Number(set.sort_order))}::double precision, sort_order_kind = 'number'`,
      );
    }
  }
  return clauses;
}

/**
 * `AdminCategoryPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `data-access/postgres/migrations/0024_categories.sql`.
 */
export class PostgresAdminCategoryAdapter extends AdminCategoryPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('categories', schema);
  }

  async storedCategory(id: string): Promise<CategoryRow | null> {
    const key = requireObjectIdHex(id);
    const row = await this.db.queryOne<CategorySqlRow>(pgSql`
      SELECT ${SELECT_COLS}
      FROM ${this.table}
      WHERE id = ${key}
      LIMIT 1
    `);
    return row === null ? null : mapCategoryRow(row, false);
  }

  async categoryToEdit(id: string): Promise<CategoryRow | null> {
    const key = requireObjectIdHex(id);
    const row = await this.db.queryOne<CategorySqlRow>(pgSql`
      SELECT ${SELECT_COLS}
      FROM ${this.table}
      WHERE id = ${key}
      LIMIT 1
    `);
    return row === null ? null : mapCategoryRow(row, true);
  }

  async saveLegacyCategory(
    categoryId: string,
    edit: LegacyCategoryEdit,
  ): Promise<LegacyCategorySave> {
    const key = requireObjectIdHex(categoryId);
    const now = new Date().toISOString();
    const sets: PgSqlFragment[] = [];
    if (edit.name !== undefined) {
      sets.push(pgSql`name = ${String(edit.name)}`);
    }
    if (edit.image !== undefined) {
      sets.push(pgSql`image = ${toJsonbStringOrNull(edit.image)}::jsonb`);
    }
    if (edit.banner !== undefined) {
      sets.push(pgSql`banner = ${toJsonbStringOrNull(edit.banner)}::jsonb`);
    }
    sets.push(pgSql`updated_at = ${now}::timestamptz`);

    try {
      const row = await this.db.queryOne<CategorySqlRow>(pgSql`
        UPDATE ${this.table}
        SET ${pgJoin(sets, ', ')}
        WHERE id = ${key}
        RETURNING ${SELECT_COLS}
      `);
      return {
        outcome: 'saved',
        category: row === null ? null : mapCategoryRow(row, true),
      };
    } catch (error) {
      if (isPgUniqueViolation(error) && edit.name !== undefined) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async activeCategoryInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const key = requireObjectIdHex(categoryId);
    const exec = pgDirectExecutorOf(tx);
    const row = await exec.queryOne<CategorySqlRow>(pgSql`
      SELECT ${SELECT_COLS}
      FROM ${this.table}
      WHERE id = ${key}
        AND lifecycle_status_kind = 'enum'
        AND lifecycle_status = 'active'
      LIMIT 1
    `);
    return row === null ? null : mapCategoryRow(row, false);
  }

  async saveCategoryAtRevision(
    categoryId: string,
    revision: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const key = requireObjectIdHex(categoryId);
    const exec = pgDirectExecutorOf(tx);
    const now = new Date().toISOString();
    const setClauses = buildRevisionSetClauses(set);

    const revisionFilter =
      revision === undefined || revision === null
        ? pgSql`revision_kind IS NULL`
        : pgSql`revision_kind IN ('number', 'raw') AND revision = ${String(parseRevisionNumber(revision))}::double precision`;

    const revisionUpdate =
      revision === undefined || revision === null
        ? pgSql`revision = 1, revision_text = NULL, revision_kind = 'number'`
        : pgSql`revision = COALESCE(revision, 0) + 1, revision_text = NULL, revision_kind = CASE WHEN (COALESCE(revision, 0) + 1) >= 1 THEN 'number' ELSE 'raw' END`;

    const allSets = [
      ...setClauses,
      revisionUpdate,
      pgSql`updated_at = ${now}::timestamptz`,
    ];

    try {
      const row = await exec.queryOne<CategorySqlRow>(pgSql`
        UPDATE ${this.table}
        SET ${pgJoin(allSets, ', ')}
        WHERE id = ${key}
          AND lifecycle_status_kind = 'enum'
          AND lifecycle_status = 'active'
          AND (${revisionFilter})
        RETURNING ${SELECT_COLS}
      `);
      return row === null ? null : mapCategoryRow(row, false);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw pgDirectDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async committedCategory(categoryId: string): Promise<CategoryRow | null> {
    const key = requireObjectIdHex(categoryId);
    const row = await this.db.queryOne<CategorySqlRow>(pgSql`
      SELECT ${SELECT_COLS}
      FROM ${this.table}
      WHERE id = ${key}
      LIMIT 1
    `);
    return row === null ? null : mapCategoryRow(row, false);
  }
}
