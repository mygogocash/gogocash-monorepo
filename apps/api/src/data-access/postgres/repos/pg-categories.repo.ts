import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `categories` from `0024_categories.sql`. */
export interface PgCategoryRow extends Record<string, unknown> {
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
  retired_at: Date | null;
  retired_at_kind: string | null;
  purge_after: Date | null;
  purge_after_text: string | null;
  purge_after_kind: string | null;
  image: unknown;
  banner: unknown;
  image_asset: unknown;
  banner_asset: unknown;
  sort_order: number | null;
  sort_order_kind: string | null;
  extra: unknown;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgCategoryInsert = Pick<PgCategoryRow, 'id'> &
  Partial<Omit<PgCategoryRow, 'id'>>;

export type PgCategoryPatch = Partial<Omit<PgCategoryRow, 'id'>>;

const CATEGORY_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'name', kind: 'scalar' },
  { column: 'name_normalized', kind: 'scalar' },
  { column: 'name_normalized_kind', kind: 'scalar' },
  { column: 'icon_key', kind: 'scalar' },
  { column: 'icon_key_kind', kind: 'scalar' },
  { column: 'lifecycle_status', kind: 'scalar' },
  { column: 'lifecycle_status_kind', kind: 'scalar' },
  { column: 'revision', kind: 'double' },
  { column: 'revision_text', kind: 'scalar' },
  { column: 'revision_kind', kind: 'scalar' },
  { column: 'retired_at', kind: 'timestamptz' },
  { column: 'retired_at_kind', kind: 'scalar' },
  { column: 'purge_after', kind: 'timestamptz' },
  { column: 'purge_after_text', kind: 'scalar' },
  { column: 'purge_after_kind', kind: 'scalar' },
  { column: 'image', kind: 'jsonb' },
  { column: 'banner', kind: 'jsonb' },
  { column: 'image_asset', kind: 'jsonb' },
  { column: 'banner_asset', kind: 'jsonb' },
  { column: 'sort_order', kind: 'double' },
  { column: 'sort_order_kind', kind: 'scalar' },
  { column: 'extra', kind: 'jsonb' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_CATEGORY_COLS = pgRaw(
  CATEGORY_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `categories` (`0024_categories.sql`,
 * decision `2A`).
 */
export class PgCategoriesRepo {
  private readonly categoriesTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.categoriesTable = pgTable('categories', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgCategoryRow | null> {
    return executorFor(this.db, tx).queryOne<PgCategoryRow>(
      pgSql`SELECT ${SELECT_CATEGORY_COLS} FROM ${this.categoriesTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgCategoryRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgCategoryRow>(
      pgSql`SELECT ${SELECT_CATEGORY_COLS} FROM ${this.categoriesTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByName(
    name: string | null,
    tx?: TransactionToken | null,
  ): Promise<PgCategoryRow | null> {
    return executorFor(this.db, tx).queryOne<PgCategoryRow>(
      pgSql`SELECT ${SELECT_CATEGORY_COLS} FROM ${this.categoriesTable}
        WHERE name IS NOT DISTINCT FROM ${name}::text`,
    );
  }

  async findByNormalizedName(
    normalized: string,
    tx?: TransactionToken | null,
  ): Promise<PgCategoryRow | null> {
    return executorFor(this.db, tx).queryOne<PgCategoryRow>(
      pgSql`SELECT ${SELECT_CATEGORY_COLS} FROM ${this.categoriesTable}
        WHERE name_normalized = ${normalized}
          AND name_normalized IS NOT NULL`,
    );
  }

  async listByLifecycleStatus(
    status?: string,
    tx?: TransactionToken | null,
  ): Promise<PgCategoryRow[]> {
    const statusClause =
      status !== undefined
        ? pgSql` WHERE lifecycle_status = ${status}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgCategoryRow>(
      pgSql`SELECT ${SELECT_CATEGORY_COLS} FROM ${this.categoriesTable}${statusClause}
        ORDER BY sort_order ASC NULLS LAST, name ASC NULLS LAST, id ASC`,
    );
  }

  async insert(
    row: PgCategoryInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.categoriesTable,
      CATEGORY_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgCategoryPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.categoriesTable,
      id,
      CATEGORY_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.categoriesTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
