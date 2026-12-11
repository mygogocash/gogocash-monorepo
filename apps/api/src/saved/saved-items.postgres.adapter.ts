import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { INVOLVE_SHOP_SOURCE } from 'src/involve-xtra/schemas/involve-shop.schema';

import {
  SavedItemsPort,
  type SavedKey,
  type SavedPageRow,
  type SavedWriteResult,
} from './saved-items.port';
import type { SavedItemKind } from './schemas/saved-item.schema';

export type SavedItemsPostgresTableSchemas = {
  savedSchema?: string;
  shopsSchema?: string;
};

type CountSqlRow = {
  count: number;
};

type SavedPageSqlRow = {
  ref: string;
  created_at: Date;
};

/**
 * `SavedItemsPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `saved_items` (`0051_platform_ops_and_misc_tables.sql`) and `involve_shops`
 * (`0025_involve_xtra.sql`).
 */
@Injectable()
export class PostgresSavedItemsAdapter extends SavedItemsPort {
  private readonly db: PgQueryExecutor;
  private readonly savedTable: PgRawSql;
  private readonly shopsTable: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    tables?: SavedItemsPostgresTableSchemas,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.savedTable = pgTable('saved_items', tables?.savedSchema ?? schema);
    this.shopsTable = pgTable('involve_shops', tables?.shopsSchema ?? schema);
  }

  async shopExists(shopId: number): Promise<boolean> {
    if (!Number.isFinite(shopId)) {
      const row = await this.db.queryOne<Record<string, unknown>>(
        pgSql`SELECT 1 FROM ${this.shopsTable} WHERE FALSE LIMIT 1`,
      );
      return row !== null;
    }
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT 1
            FROM ${this.shopsTable}
            WHERE source = ${INVOLVE_SHOP_SOURCE}
              AND shop_id_kind = 'number'
              AND shop_id = ${String(shopId)}
            LIMIT 1`,
    );
    return row !== null;
  }

  async itemExists(key: SavedKey): Promise<boolean> {
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT 1
            FROM ${this.savedTable}
            WHERE user_id = ${key.userId}
              AND kind = ${key.kind}
              AND ref = ${key.ref}
            LIMIT 1`,
    );
    return row !== null;
  }

  async countKind(userId: string, kind: SavedItemKind): Promise<number> {
    const row = await this.db.queryOne<CountSqlRow>(
      pgSql`SELECT count(*)::int AS count
            FROM ${this.savedTable}
            WHERE user_id = ${userId}
              AND kind = ${kind}`,
    );
    return Number(row?.count ?? 0);
  }

  async insertIfAbsent(key: SavedKey): Promise<SavedWriteResult> {
    const id = new Types.ObjectId().toHexString();
    try {
      const inserted = await this.db.queryOne<Record<string, unknown>>(
        pgSql`INSERT INTO ${this.savedTable} (
                id, user_id, kind, ref, created_at, updated_at
              ) VALUES (
                ${id}, ${key.userId}, ${key.kind}, ${key.ref}, now(), now()
              )
              ON CONFLICT (user_id, kind, ref) DO NOTHING
              RETURNING 1`,
      );
      return inserted !== null ? 'inserted' : 'duplicate';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async deleteOne(key: SavedKey): Promise<void> {
    await this.db.execute(
      pgSql`DELETE FROM ${this.savedTable}
            WHERE user_id = ${key.userId}
              AND kind = ${key.kind}
              AND ref = ${key.ref}`,
    );
  }

  async page(
    userId: string,
    kind: SavedItemKind,
    skip: number,
    limit: number,
  ): Promise<{ total: number; rows: SavedPageRow[] }> {
    const [countRow, rows] = await Promise.all([
      this.db.queryOne<CountSqlRow>(
        pgSql`SELECT count(*)::int AS count
              FROM ${this.savedTable}
              WHERE user_id = ${userId}
                AND kind = ${kind}`,
      ),
      this.db.query<SavedPageSqlRow>(
        pgSql`SELECT ref, created_at
              FROM ${this.savedTable}
              WHERE user_id = ${userId}
                AND kind = ${kind}
              ORDER BY created_at DESC, id DESC
              OFFSET ${skip}
              LIMIT ${limit}`,
      ),
    ]);
    return {
      total: Number(countRow?.count ?? 0),
      rows: rows.map((row) => ({
        ref: row.ref,
        createdAt: row.created_at,
      })),
    };
  }
}
