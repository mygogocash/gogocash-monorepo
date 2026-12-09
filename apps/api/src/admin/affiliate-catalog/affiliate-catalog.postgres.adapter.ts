import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';

import {
  AffiliateCatalogPort,
  type CatalogueCoverageRow,
} from './affiliate-catalog.port';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

type StoredCoveragePgRow = {
  source: string;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  last_synced_at: string | null;
};

/**
 * Direct-`pg` PostgreSQL adapter for `AffiliateCatalogPort`.
 * Reads `offers` (`0033_offers.sql`), folding `NULL` and `''` `source` into
 * `'involve'` and formatting `MAX(partner_last_synced_at)` in UTC.
 */
export class PostgresAffiliateCatalogAdapter extends AffiliateCatalogPort {
  private readonly offersTable: ReturnType<typeof pgTable>;

  constructor(
    private readonly connection: PgConnection,
    schema?: string,
  ) {
    super();
    this.offersTable = pgTable('offers', schema);
  }

  async coverageBySource(): Promise<CatalogueCoverageRow[]> {
    const db = toPgExecutor(this.connection);
    const rows = await db.query<StoredCoveragePgRow>(pgSql`
      SELECT
        COALESCE(NULLIF(source, ''), 'involve') AS source,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (
          WHERE status IS DISTINCT FROM 'pending_review'
            AND status IS DISTINCT FROM 'rejected'
        )::int AS approved,
        COUNT(*) FILTER (WHERE status = 'pending_review')::int AS pending_review,
        COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
        to_char(MAX(partner_last_synced_at) AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS last_synced_at
      FROM ${this.offersTable}
      GROUP BY COALESCE(NULLIF(source, ''), 'involve')
    `);

    return rows.map((row) => ({
      source: row.source,
      total: row.total,
      approved: row.approved,
      pending_review: row.pending_review,
      rejected: row.rejected,
      last_synced_at: row.last_synced_at ? new Date(row.last_synced_at) : null,
    }));
  }
}
