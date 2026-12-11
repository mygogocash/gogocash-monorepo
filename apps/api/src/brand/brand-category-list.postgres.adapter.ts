import { Injectable } from '@nestjs/common';

import {
  type PgPoolConnection,
  type PgRawSql,
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  BrandCategoryListPort,
  type BrandCategoryListRow,
} from './brand-category-list.port';

/** #4365: a slow category read fails closed at five seconds, never hangs. */
const CATEGORY_LIST_STATEMENT_TIMEOUT = '5s';

type PgCategoryRow = {
  id: string;
  name: string | null;
};

/**
 * `BrandCategoryListPort` on PostgreSQL (`categories` table, #6464 Part 2).
 * Reads listed categories (`lifecycle_status = 'active'` or legacy rows where
 * `lifecycle_status_kind IS NULL`) inside a `5s` transaction-local statement
 * timeout so slow reads throw instead of stalling brand saves.
 */
@Injectable()
export class PostgresBrandCategoryListAdapter extends BrandCategoryListPort {
  private readonly categoriesTable: PgRawSql;

  constructor(
    private readonly pool: PgPoolConnection,
    schema?: string,
  ) {
    super();
    this.categoriesTable = pgTable('categories', schema);
  }

  async findListedCategories(): Promise<BrandCategoryListRow[]> {
    const rows = await toPgPoolExecutor(this.pool).runWithStatementTimeout(
      CATEGORY_LIST_STATEMENT_TIMEOUT,
      (tx) =>
        tx.query<PgCategoryRow>(
          pgSql`
            SELECT id, name
            FROM ${this.categoriesTable}
            WHERE (lifecycle_status_kind = 'enum' AND lifecycle_status = 'active')
               OR lifecycle_status_kind IS NULL
          `,
        ),
    );

    return rows.map((row) =>
      row.name === null ? { _id: row.id } : { _id: row.id, name: row.name },
    );
  }
}
