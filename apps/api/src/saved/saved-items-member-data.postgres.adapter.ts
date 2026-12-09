import { Injectable } from '@nestjs/common';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  SavedItemsMemberDataPort,
  type SavedExportRow,
} from './saved-items-member-data.port';
import type { SavedItemKind } from './schemas/saved-item.schema';

type SavedExportSqlRow = {
  kind: SavedItemKind;
  ref: string;
  created_at: Date;
};

/**
 * `SavedItemsMemberDataPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `saved_items` (`0051_platform_ops_and_misc_tables.sql`).
 */
@Injectable()
export class PostgresSavedItemsMemberDataAdapter extends SavedItemsMemberDataPort {
  private readonly db: PgQueryExecutor;
  private readonly savedTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.savedTable = pgTable('saved_items', schema);
  }

  async listForExport(userId: string): Promise<SavedExportRow[]> {
    const rows = await this.db.query<SavedExportSqlRow>(
      pgSql`SELECT kind, ref, created_at
            FROM ${this.savedTable}
            WHERE user_id = ${userId}
            ORDER BY created_at ASC, id ASC`,
    );
    return rows.map((row) => ({
      kind: row.kind,
      ref: row.ref,
      createdAt: row.created_at,
    }));
  }

  async purge(userId: string): Promise<number> {
    return this.db.execute(
      pgSql`DELETE FROM ${this.savedTable}
            WHERE user_id = ${userId}`,
    );
  }
}
