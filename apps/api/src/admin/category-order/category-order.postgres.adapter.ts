import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CategoryOrderPort,
  type ActiveCategoryRow,
} from './category-order.port';

type ActiveCategoryPgRow = {
  id: string;
  sort_order: number | string | null;
  sort_order_kind: string | null;
};

/**
 * `CategoryOrderPort` backed directly by PostgreSQL (`0024_categories.sql`).
 *
 * Reads active (`lifecycle_status_kind = 'enum' AND lifecycle_status = 'active'`)
 * and legacy status-less (`lifecycle_status_kind IS NULL`) categories, preserving
 * absent vs explicit `null` `sort_order`, and applies `setPositions` in order
 * using explicit UTC timestamps so `updated_at` advances even when `sort_order`
 * does not change.
 */
export class PostgresCategoryOrderAdapter extends CategoryOrderPort {
  private readonly db: PgQueryExecutor;
  private readonly categoriesTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.categoriesTable = pgTable('categories', schema);
  }

  async activeCategories(): Promise<ActiveCategoryRow[]> {
    const rows = await this.db.query<ActiveCategoryPgRow>(pgSql`
      SELECT id, sort_order, sort_order_kind
      FROM ${this.categoriesTable}
      WHERE (lifecycle_status_kind = 'enum' AND lifecycle_status = 'active')
         OR lifecycle_status_kind IS NULL
    `);
    return rows.map((row) => {
      const out: ActiveCategoryRow = { _id: row.id };
      if (row.sort_order_kind === 'null') {
        out.sort_order = null;
      } else if (row.sort_order_kind === 'number' && row.sort_order !== null) {
        out.sort_order = Number(row.sort_order);
      }
      return out;
    });
  }

  async setPositions(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    for (let i = 0; i < ids.length; i += 1) {
      const nowIso = new Date().toISOString();
      await this.db.execute(pgSql`
        UPDATE ${this.categoriesTable}
        SET sort_order = ${String(i)}::double precision,
            sort_order_kind = 'number',
            updated_at = ${nowIso}::timestamptz
        WHERE id = ${ids[i]}
      `);
    }
  }
}
