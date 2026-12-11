import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import type { BrandPopularityRow } from './quest-brand-popularity';
import { QuestBrandPopularityPort } from './quest-brand-popularity.port';

interface PopularityPgRow extends Record<string, unknown> {
  merchant_id: string | number;
  conversions: string | number;
}

/**
 * Direct-`pg` Postgres implementation of `QuestBrandPopularityPort` backed by
 * `conversions` (`0006_core_conversions.sql`).
 */
export class QuestBrandPopularityPostgresAdapter extends QuestBrandPopularityPort {
  private readonly db: PgQueryExecutor;
  private readonly conversions: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.conversions = pgTable('conversions', schema);
  }

  async mostConvertingMerchants(limit: number): Promise<BrandPopularityRow[]> {
    if (limit <= 0) return [];
    const rows = await this.db.query<PopularityPgRow>(pgSql`
      SELECT
        merchant_id::float8 AS merchant_id,
        COUNT(*)::int AS conversions
      FROM ${this.conversions}
      WHERE conversion_status IN ('approved', 'paid')
        AND merchant_id IS NOT NULL
      GROUP BY merchant_id
      ORDER BY conversions DESC, merchant_id ASC
      LIMIT ${limit}
    `);

    return rows.map((row) => ({
      _id: Number(row.merchant_id),
      conversions: Number(row.conversions),
    }));
  }
}
