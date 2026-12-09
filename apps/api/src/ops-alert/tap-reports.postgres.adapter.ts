import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import {
  TapReportsPort,
  type ConversionCountBucket,
  type ConversionProgrammeKey,
  type ConversionWindowBucket,
  type FailedTapBucket,
  type TapCountBucket,
  type TapReportOfferName,
  type TapReportWindows,
  type TapWindowBucket,
} from './tap-reports.port';

/** Matches `TAP_READ_MAX_MS = 60_000` on `MongoTapReportsAdapter`. */
const TAP_READ_STATEMENT_TIMEOUT = '60000ms';

/**
 * `TapReportsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), reading
 * `tracking_taps` (`0022`), `offers` (`0033`), `conversions` (`0006`), and
 * `tracking_tap_drop_counts` (`0051`).
 *
 * The shop-orders watch's four bounded reads (`hasSuccessTapBefore`,
 * `successTapWindowCounts`, `conversionWindowCounts`, and `offerNamesBounded`)
 * run inside a transaction-local `statement_timeout` of 60 seconds.
 */
export class PostgresTapReportsAdapter extends TapReportsPort {
  private readonly db: PgPoolExecutor;
  private readonly tapsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly dropCountsTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.tapsTable = pgTable('tracking_taps', schema);
    this.offersTable = pgTable('offers', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.dropCountsTable = pgTable('tracking_tap_drop_counts', schema);
  }

  async hasTapBefore(before: Date): Promise<boolean> {
    const row = await this.db.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.tapsTable}
            WHERE occurred_at < ${before.toISOString()}::timestamptz
            LIMIT 1`,
    );
    return row !== null;
  }

  async failedTapBuckets(from: Date, to: Date): Promise<FailedTapBucket[]> {
    const rows = await this.db.query<{
      offer_id: number | null;
      partner: string | null;
      shop_id: string | null;
      countries: string[] | null;
      failed: string | number;
      codes: Array<{ code?: string | null; n: number | string }>;
    }>(
      pgSql`WITH code_counts AS (
              SELECT offer_id,
                     partner,
                     shop_id,
                     countries,
                     failure_code,
                     COUNT(*)::bigint AS n
              FROM ${this.tapsTable}
              WHERE result = 'failure'
                AND occurred_at >= ${from.toISOString()}::timestamptz
                AND occurred_at < ${to.toISOString()}::timestamptz
              GROUP BY offer_id, partner, shop_id, countries, failure_code
            )
            SELECT offer_id,
                   partner,
                   shop_id,
                   countries,
                   SUM(n)::bigint AS failed,
                   jsonb_agg(
                     CASE
                       WHEN failure_code IS NULL THEN jsonb_build_object('n', n)
                       ELSE jsonb_build_object('code', failure_code, 'n', n)
                     END
                   ) AS codes
            FROM code_counts
            GROUP BY offer_id, partner, shop_id, countries
            ORDER BY SUM(n) DESC`,
    );
    return rows.map((row) => {
      const id: FailedTapBucket['_id'] = {};
      if (row.offer_id !== null) id.offer_id = Number(row.offer_id);
      if (row.partner !== null) id.partner = row.partner;
      if (row.shop_id !== null) id.shop_id = row.shop_id;
      if (row.countries !== null) id.countries = row.countries;
      return {
        _id: id,
        failed: Number(row.failed),
        codes: (row.codes ?? []).map((entry) => ({
          ...(entry.code !== undefined && entry.code !== null
            ? { code: entry.code }
            : {}),
          n: Number(entry.n),
        })),
      };
    });
  }

  async droppedTapCount(dayKey: string): Promise<number | null> {
    const row = await this.db.queryOne<{ count: string | number }>(
      pgSql`SELECT count
            FROM ${this.dropCountsTable}
            WHERE id = ${dayKey}
            LIMIT 1`,
    );
    return row === null ? null : Number(row.count);
  }

  async offerNames(offerIds: readonly number[]): Promise<TapReportOfferName[]> {
    return this.queryOfferNames(this.db, offerIds);
  }

  async successTapCounts(from: Date, to: Date): Promise<TapCountBucket[]> {
    const rows = await this.db.query<{
      source: string | null;
      offer_id: number;
      count: string | number;
    }>(
      pgSql`SELECT partner AS source,
                   offer_id,
                   COUNT(*)::bigint AS count
            FROM ${this.tapsTable}
            WHERE result = 'success'
              AND occurred_at >= ${from.toISOString()}::timestamptz
              AND occurred_at < ${to.toISOString()}::timestamptz
              AND offer_id IS NOT NULL
            GROUP BY partner, offer_id`,
    );
    return rows.map((row) => ({
      _id: {
        ...(row.source !== null ? { source: row.source } : {}),
        offer_id: Number(row.offer_id),
      },
      count: Number(row.count),
    }));
  }

  async conversionCounts(
    from: Date,
    to: Date,
  ): Promise<ConversionCountBucket[]> {
    const syntheticNames = [...SYNTHETIC_PAYOUT_OFFER_NAMES];
    const rows = await this.db.query<{
      source: string | null;
      offer_id: string | number;
      catalog_offer_source: string | null;
      catalog_offer_id: string | number | null;
      count: string | number;
      offer_name: string | null;
    }>(
      pgSql`SELECT source,
                   offer_id,
                   catalog_offer_source,
                   catalog_offer_id,
                   COUNT(*)::bigint AS count,
                   MAX(offer_name COLLATE "C") AS offer_name
            FROM ${this.conversionsTable}
            WHERE quest_synthetic_reward IS DISTINCT FROM TRUE
              AND (offer_name IS NULL OR offer_name <> ALL(${syntheticNames}::text[]))
              AND datetime_conversion >= ${from.toISOString()}::timestamptz
              AND datetime_conversion < ${to.toISOString()}::timestamptz
              AND offer_id IS NOT NULL
            GROUP BY source, offer_id, catalog_offer_source, catalog_offer_id`,
    );
    return rows.map((row) => ({
      _id: programmeKey(row),
      count: Number(row.count),
      offer_name: row.offer_name ?? null,
    }));
  }

  async hasSuccessTapBefore(before: Date): Promise<boolean> {
    return this.db.runWithStatementTimeout(
      TAP_READ_STATEMENT_TIMEOUT,
      async (tx) => {
        const row = await tx.queryOne<{ present: number }>(
          pgSql`SELECT 1 AS present
                FROM ${this.tapsTable}
                WHERE result = 'success'
                  AND occurred_at < ${before.toISOString()}::timestamptz
                LIMIT 1`,
        );
        return row !== null;
      },
    );
  }

  async successTapWindowCounts(
    windows: TapReportWindows,
  ): Promise<TapWindowBucket[]> {
    return this.db.runWithStatementTimeout(
      TAP_READ_STATEMENT_TIMEOUT,
      async (tx) => {
        const rows = await tx.query<{
          source: string | null;
          offer_id: number;
          baseline: string | number;
          recent: string | number;
        }>(
          pgSql`SELECT partner AS source,
                       offer_id,
                       COUNT(*) FILTER (WHERE occurred_at < ${windows.recentStart.toISOString()}::timestamptz)::bigint AS baseline,
                       COUNT(*) FILTER (WHERE occurred_at >= ${windows.recentStart.toISOString()}::timestamptz)::bigint AS recent
                FROM ${this.tapsTable}
                WHERE result = 'success'
                  AND occurred_at >= ${windows.baselineStart.toISOString()}::timestamptz
                  AND occurred_at < ${windows.recentEnd.toISOString()}::timestamptz
                  AND offer_id IS NOT NULL
                GROUP BY partner, offer_id`,
        );
        return rows.map((row) => ({
          _id: {
            ...(row.source !== null ? { source: row.source } : {}),
            offer_id: Number(row.offer_id),
          },
          baseline: Number(row.baseline),
          recent: Number(row.recent),
        }));
      },
    );
  }

  async conversionWindowCounts(
    windows: TapReportWindows,
  ): Promise<ConversionWindowBucket[]> {
    const syntheticNames = [...SYNTHETIC_PAYOUT_OFFER_NAMES];
    return this.db.runWithStatementTimeout(
      TAP_READ_STATEMENT_TIMEOUT,
      async (tx) => {
        const rows = await tx.query<{
          source: string | null;
          offer_id: string | number;
          catalog_offer_source: string | null;
          catalog_offer_id: string | number | null;
          baseline: string | number;
          recent: string | number;
          offer_name: string | null;
        }>(
          pgSql`SELECT source,
                       offer_id,
                       catalog_offer_source,
                       catalog_offer_id,
                       COUNT(*) FILTER (WHERE datetime_conversion < ${windows.recentStart.toISOString()}::timestamptz)::bigint AS baseline,
                       COUNT(*) FILTER (WHERE datetime_conversion >= ${windows.recentStart.toISOString()}::timestamptz)::bigint AS recent,
                       MAX(offer_name COLLATE "C") AS offer_name
                FROM ${this.conversionsTable}
                WHERE quest_synthetic_reward IS DISTINCT FROM TRUE
                  AND (offer_name IS NULL OR offer_name <> ALL(${syntheticNames}::text[]))
                  AND datetime_conversion >= ${windows.baselineStart.toISOString()}::timestamptz
                  AND datetime_conversion < ${windows.recentEnd.toISOString()}::timestamptz
                  AND offer_id IS NOT NULL
                GROUP BY source, offer_id, catalog_offer_source, catalog_offer_id`,
        );
        return rows.map((row) => ({
          _id: programmeKey(row),
          baseline: Number(row.baseline),
          recent: Number(row.recent),
          offer_name: row.offer_name ?? null,
        }));
      },
    );
  }

  async offerNamesBounded(
    offerIds: readonly number[],
  ): Promise<TapReportOfferName[]> {
    if (offerIds.length === 0) return [];
    return this.db.runWithStatementTimeout(TAP_READ_STATEMENT_TIMEOUT, (tx) =>
      this.queryOfferNames(tx, offerIds),
    );
  }

  private async queryOfferNames(
    executor: PgQueryExecutor,
    offerIds: readonly number[],
  ): Promise<TapReportOfferName[]> {
    if (offerIds.length === 0) return [];
    const rows = await executor.query<{
      offer_id: string | number;
      source: string | null;
      offer_name: string | null;
      offer_name_display: string | null;
    }>(
      pgSql`SELECT offer_id, source, offer_name, offer_name_display
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${[...new Set(offerIds)]}::bigint[])`,
    );
    return rows.map((row) => ({
      offer_id: Number(row.offer_id),
      ...(row.source !== null ? { source: row.source } : {}),
      ...(row.offer_name !== null ? { offer_name: row.offer_name } : {}),
      ...(row.offer_name_display !== null
        ? { offer_name_display: row.offer_name_display }
        : {}),
    }));
  }
}

function programmeKey(row: {
  source: string | null;
  offer_id: string | number;
  catalog_offer_source: string | null;
  catalog_offer_id: string | number | null;
}): ConversionProgrammeKey {
  const key: ConversionProgrammeKey = { offer_id: Number(row.offer_id) };
  if (row.source !== null) key.source = row.source;
  if (row.catalog_offer_source !== null) {
    key.catalog_offer_source = row.catalog_offer_source;
  }
  if (row.catalog_offer_id !== null) {
    key.catalog_offer_id = Number(row.catalog_offer_id);
  }
  return key;
}
