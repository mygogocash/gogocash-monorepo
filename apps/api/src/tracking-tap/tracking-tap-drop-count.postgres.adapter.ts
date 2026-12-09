import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';

/**
 * `TrackingTapDropCountPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `tracking_tap_drop_counts` (`0051_platform_ops_and_misc_tables.sql`).
 *
 * Atomically increments the daily drop counter and sets `updated_at` to the
 * caller-supplied timestamp without reading the database clock.
 */
export class PostgresTrackingTapDropCountAdapter extends TrackingTapDropCountPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable('tracking_tap_drop_counts', schema);
  }

  async addToDay(day: string, count: number, at: Date): Promise<void> {
    await this.db.execute(
      pgSql`INSERT INTO ${this.table} (id, count, updated_at)
            VALUES (${day}, ${count}, ${at.toISOString()}::timestamptz)
            ON CONFLICT (id) DO UPDATE
            SET count = ${this.table}.count + EXCLUDED.count,
                updated_at = EXCLUDED.updated_at`,
    );
  }
}
