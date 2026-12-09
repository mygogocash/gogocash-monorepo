import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  HomeLayoutPort,
  type HomeLayoutRecord,
  type StoredHomeLayout,
} from './home-layout.port';

/** A row as the raw read returns it. */
type LayoutRow = {
  market: string;
  modules: unknown;
  updated_at: Date;
  updated_by: string;
};

/**
 * `HomeLayoutPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6410 Part 1a,
 * #6529 3A), from `data-access/postgres/migrations/0008_market_home_layout.sql`.
 * It does the same as `MongoHomeLayoutAdapter`: one statement for each call, every
 * value a bound parameter.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is validated via {@link pgTable} before it is written as a quoted
 * identifier.
 *
 * Instants are bound as ISO text cast `::timestamptz` and selected directly as
 * `updated_at` (`timestamptz`), which `pg` decodes as exact UTC `Date` instances
 * regardless of session or process TimeZone. `modules` is bound as JSON text and
 * cast `::jsonb`, keeping the array order.
 *
 * `findByMarket` is an equality on `market`, served by `uniq_market_home_layout`.
 */
export class PostgresHomeLayoutAdapter extends HomeLayoutPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('market_home_layout', schema);
  }

  /** The stored layout of this exact market, or null. `'th'` is not `'TH'`. */
  async findByMarket(market: string): Promise<StoredHomeLayout | null> {
    const rows = await this.db.query<LayoutRow>(
      pgSql`SELECT market, modules, updated_at, updated_by
            FROM ${this.table}
            WHERE market = ${market}
            ORDER BY id`,
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      market: row.market,
      modules: row.modules,
      updated_at: row.updated_at,
      updated_by: row.updated_by,
    };
  }

  /**
   * `INSERT ... ON CONFLICT (market) DO UPDATE`: sets modules, updated_at and
   * updated_by, as the Mongo `$set` does, and adds the row when the market
   * has none. `market` is the key, so it stays as it is.
   */
  async replace(layout: HomeLayoutRecord): Promise<void> {
    await this.db.execute(
      pgSql`INSERT INTO ${this.table}
              (market, modules, updated_at, updated_by)
            VALUES (
              ${layout.market},
              ${JSON.stringify(layout.modules)}::jsonb,
              ${layout.updated_at.toISOString()}::timestamptz,
              ${layout.updated_by}
            )
            ON CONFLICT (market) DO UPDATE SET
              modules = EXCLUDED.modules,
              updated_at = EXCLUDED.updated_at,
              updated_by = EXCLUDED.updated_by`,
    );
  }
}
