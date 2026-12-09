import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  AppChromePort,
  type AppChromeCell,
  type StoredAppChromeCell,
} from './app-chrome.port';

/** A row as the raw read returns it. */
type ChromeRow = {
  market: string;
  slot: string;
  destination: string;
  badge: string | null;
  updated_at: Date;
  updated_by: string;
};

/**
 * `AppChromePort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6602,
 * #6529 3A), from `data-access/postgres/migrations/0001_market_app_chrome.sql`.
 * It does the same as `MongoAppChromeAdapter`, one statement for each call that
 * one sends, every value a bound parameter.
 *
 * `schema` is validated via {@link pgTable} before it is written as a quoted
 * identifier.
 *
 * Instants are bound as ISO text cast `::timestamptz` and selected directly as
 * `updated_at` (`timestamptz`), which `pg` decodes as exact UTC `Date` instances
 * regardless of session or process TimeZone.
 */
export class PostgresAppChromeAdapter extends AppChromePort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable('market_app_chrome', schema);
  }

  /**
   * In write order, by `id`: the order MongoDB's natural order gives for a
   * collection that is only inserted into and updated. An update does not
   * touch `id`, so it does not move a cell. A row with no badge comes back
   * without the `badge` field, as MongoDB returns it.
   *
   * With `maxTimeMS` the read runs in a transaction that sets
   * `statement_timeout` for it (`set_config(..., true)`, local to the
   * transaction). The server cancels the read with SQLSTATE 57014 and the
   * call throws.
   */
  async listCells(
    options: { maxTimeMS?: number } = {},
  ): Promise<StoredAppChromeCell[]> {
    const { maxTimeMS } = options;
    const rows =
      maxTimeMS === undefined
        ? await this.selectRows(this.db)
        : await this.db.runWithStatementTimeout(
            String(Math.trunc(maxTimeMS)),
            (tx) => this.selectRows(tx),
          );
    return rows.map((row) => {
      const { badge, ...rest } = row;
      return badge === null ? rest : { ...rest, badge };
    });
  }

  /**
   * `ON CONFLICT DO NOTHING` on the (market, slot) constraint: a stored row
   * keeps every field, and two seeds racing on an empty table leave one row.
   */
  async insertCellIfAbsent(cell: AppChromeCell): Promise<void> {
    // No badge: the column stays null and the row has no `badge` field.
    await this.db.execute(
      pgSql`INSERT INTO ${this.table}
              (market, slot, destination, badge, updated_at, updated_by)
            VALUES (
              ${cell.market}, ${cell.slot}, ${cell.destination}, NULL,
              ${cell.updated_at.toISOString()}::timestamptz, ${cell.updated_by}
            )
            ON CONFLICT (market, slot) DO NOTHING`,
    );
  }

  /**
   * `ON CONFLICT DO UPDATE`: sets every field of a stored row, as the Mongo
   * `$set` does. `market` and `slot` are the key, so they stay as they are.
   */
  async upsertCell(
    cell: AppChromeCell & { badge: AppChromeFeatureBadge },
  ): Promise<void> {
    await this.db.execute(
      pgSql`INSERT INTO ${this.table}
              (market, slot, destination, badge, updated_at, updated_by)
            VALUES (
              ${cell.market}, ${cell.slot}, ${cell.destination}, ${cell.badge},
              ${cell.updated_at.toISOString()}::timestamptz, ${cell.updated_by}
            )
            ON CONFLICT (market, slot) DO UPDATE SET
              destination = EXCLUDED.destination,
              badge = EXCLUDED.badge,
              updated_at = EXCLUDED.updated_at,
              updated_by = EXCLUDED.updated_by`,
    );
  }

  private selectRows(client: PgQueryExecutor): Promise<ChromeRow[]> {
    return client.query<ChromeRow>(
      pgSql`SELECT market, slot, destination, badge, updated_at, updated_by
            FROM ${this.table}
            ORDER BY id`,
    );
  }
}
