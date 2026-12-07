import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  OfferCategoryReadPort,
  type OfferCategoryRow,
  type OfferCategorySummaryRow,
} from './offer-category-read.port';

/** #4968: the shop detail's terms category read; a slow read names none. */
const TERMS_CATEGORY_READ_MAX_TIME_MS = 2_000;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const FULL_COLUMNS = pgRaw(
  `id,
   name,
   name_normalized,
   name_normalized_kind,
   icon_key,
   icon_key_kind,
   lifecycle_status,
   lifecycle_status_kind,
   revision,
   revision_text,
   revision_kind,
   ${utcCol('retired_at')},
   retired_at_kind,
   ${utcCol('purge_after')},
   purge_after_text,
   purge_after_kind,
   image,
   image IS NULL AS image_missing,
   banner,
   banner IS NULL AS banner_missing,
   image_asset,
   image_asset IS NULL AS image_asset_missing,
   banner_asset,
   banner_asset IS NULL AS banner_asset_missing,
   sort_order,
   sort_order_kind,
   extra,
   ${utcCol('created_at')},
   ${utcCol('updated_at')}`,
);

const SUMMARY_COLUMNS = pgRaw(
  `id,
   name,
   sort_order,
   sort_order_kind,
   ${utcCol('created_at')}`,
);

type RawFullCategoryRow = {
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
  image: unknown;
  image_missing: boolean;
  banner: unknown;
  banner_missing: boolean;
  image_asset: unknown;
  image_asset_missing: boolean;
  banner_asset: unknown;
  banner_asset_missing: boolean;
  sort_order: number | null;
  sort_order_kind: string | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

type RawSummaryCategoryRow = {
  id: string;
  name: string | null;
  sort_order: number | null;
  sort_order_kind: string | null;
  created_at: string | null;
};

function activeWhereClause(search: string) {
  const lifecycle = pgSql`(lifecycle_status = 'active' OR lifecycle_status_kind IS NULL)`;
  if (!search) {
    return lifecycle;
  }
  return pgSql`${lifecycle} AND name IS NOT NULL AND strpos(lower(name), lower(${search})) > 0`;
}

function toFullRow(raw: RawFullCategoryRow): OfferCategoryRow {
  const row: Record<string, unknown> = { _id: raw.id };
  if (raw.name !== null) row.name = raw.name;

  if (raw.name_normalized_kind === 'null') row.name_normalized = null;
  else if (raw.name_normalized_kind === 'string') {
    row.name_normalized = raw.name_normalized;
  }

  if (
    (raw.icon_key_kind === 'enum' || raw.icon_key_kind === 'raw') &&
    raw.icon_key !== null
  ) {
    row.icon_key = raw.icon_key;
  }

  if (raw.lifecycle_status_kind === 'null') row.lifecycle_status = null;
  else if (
    (raw.lifecycle_status_kind === 'enum' ||
      raw.lifecycle_status_kind === 'raw') &&
    raw.lifecycle_status !== null
  ) {
    row.lifecycle_status = raw.lifecycle_status;
  }

  if (raw.revision_kind === 'number' || raw.revision_kind === 'raw') {
    row.revision = raw.revision;
  } else if (raw.revision_kind === 'string') {
    row.revision = raw.revision_text;
  }

  if (raw.retired_at_kind === 'null') row.retired_at = null;
  else if (raw.retired_at_kind === 'date' && raw.retired_at !== null) {
    row.retired_at = new Date(raw.retired_at);
  }

  if (raw.purge_after_kind === 'null') row.purge_after = null;
  else if (raw.purge_after_kind === 'date' && raw.purge_after !== null) {
    row.purge_after = new Date(raw.purge_after);
  } else if (raw.purge_after_kind === 'text') {
    row.purge_after = raw.purge_after_text;
  }

  if (!raw.image_missing) row.image = raw.image;
  if (!raw.banner_missing) row.banner = raw.banner;
  if (!raw.image_asset_missing) row.image_asset = raw.image_asset;
  if (!raw.banner_asset_missing) row.banner_asset = raw.banner_asset;

  if (raw.sort_order_kind === 'null') row.sort_order = null;
  else if (raw.sort_order_kind === 'number') row.sort_order = raw.sort_order;

  if (raw.created_at !== null) row.createdAt = new Date(raw.created_at);
  if (raw.updated_at !== null) row.updatedAt = new Date(raw.updated_at);

  if (
    raw.extra !== null &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    Object.assign(row, raw.extra as Record<string, unknown>);
  }

  return row as OfferCategoryRow;
}

function toSummaryRow(raw: RawSummaryCategoryRow): OfferCategorySummaryRow {
  const row: OfferCategorySummaryRow = { _id: raw.id };
  if (raw.name !== null) row.name = raw.name;
  if (raw.sort_order_kind === 'null') row.sort_order = null;
  else if (raw.sort_order_kind === 'number') row.sort_order = raw.sort_order;
  if (raw.created_at !== null) row.createdAt = new Date(raw.created_at);
  return row;
}

/**
 * `OfferCategoryReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed
 * by `0024_categories.sql`. Every read is parameterized; summary and by-name
 * reads run inside a transaction-local `statement_timeout`.
 */
export class PostgresOfferCategoryReadAdapter extends OfferCategoryReadPort {
  private readonly db: PgPoolExecutor;
  private readonly categoriesTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.categoriesTable = pgTable('categories', schema);
  }

  async findActive(search: string): Promise<OfferCategoryRow[]> {
    const rows = await this.db.query<RawFullCategoryRow>(
      pgSql`SELECT ${FULL_COLUMNS}
            FROM ${this.categoriesTable}
            WHERE ${activeWhereClause(search)}`,
    );
    return rows.map(toFullRow);
  }

  async findActiveForSummary(
    search: string,
  ): Promise<OfferCategorySummaryRow[]> {
    const rows = await this.db.runWithStatementTimeout(
      `${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`,
      (tx: PgQueryExecutor) =>
        tx.query<RawSummaryCategoryRow>(
          pgSql`SELECT ${SUMMARY_COLUMNS}
                FROM ${this.categoriesTable}
                WHERE ${activeWhereClause(search)}`,
        ),
    );
    return rows.map(toSummaryRow);
  }

  async findActiveByName(name: string): Promise<OfferCategorySummaryRow[]> {
    const trimmedLower = name.trim().toLowerCase();
    const rows = await this.db.runWithStatementTimeout(
      `${TERMS_CATEGORY_READ_MAX_TIME_MS}ms`,
      (tx: PgQueryExecutor) =>
        tx.query<RawSummaryCategoryRow>(
          pgSql`SELECT ${SUMMARY_COLUMNS}
                FROM ${this.categoriesTable}
                WHERE (lifecycle_status = 'active' OR lifecycle_status_kind IS NULL)
                  AND name IS NOT NULL
                  AND lower(btrim(name, E' \\t\\r\\n\\v\\f')) = ${trimmedLower}`,
        ),
    );
    return rows.map(toSummaryRow);
  }
}
