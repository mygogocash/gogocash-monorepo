import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { MEMBER_CLAIM_ATTRIBUTION_SOURCE } from 'src/involve/claim-attach-unattributed';

import {
  AlertSweepsPort,
  type AlertSweepOfferName,
  type OfferBrandRef,
  type PendingReviewOffer,
  type StuckMintReservation,
  type UntaggedOrderDayBucket,
} from './alert-sweeps.port';

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const BANGKOK_ZONE = 'Asia/Bangkok';
const MEMBER_TAG_POSTGRES_PATTERN =
  '^[[:space:]]*user_id:[0-9a-fA-F]{24}[[:space:]]*$';

/**
 * `AlertSweepsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), reading
 * and stamping `offers` (`0033`), `affiliate_mint_reservations` (`0029`), and
 * `conversions` (`0006`).
 */
export class PostgresAlertSweepsAdapter extends AlertSweepsPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly reservationsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.reservationsTable = pgTable('affiliate_mint_reservations', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  async pendingReviewOffers(limit: number): Promise<PendingReviewOffer[]> {
    if (limit <= 0) return [];
    const rows = await this.db.query<{
      id: string;
      offer_name: string | null;
      offer_name_display: string | null;
    }>(
      pgSql`SELECT id, offer_name, offer_name_display
            FROM ${this.offersTable}
            WHERE status = 'pending_review'
              AND ops_alerted_at IS NULL
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT ${limit}`,
    );
    return rows.map((row) => ({
      _id: row.id,
      ...(row.offer_name !== null ? { offer_name: row.offer_name } : {}),
      ...(row.offer_name_display !== null
        ? { offer_name_display: row.offer_name_display }
        : {}),
    }));
  }

  async stampOffersAlerted(ids: readonly string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    const normalized = [...new Set(ids.map((id) => id.toLowerCase()))];
    await this.db.execute(
      pgSql`UPDATE ${this.offersTable}
            SET ops_alerted_at = ${at.toISOString()}::timestamptz
            WHERE id = ANY(${normalized}::text[])`,
    );
  }

  async stuckMintReservations(
    cutoff: Date,
    limit: number,
  ): Promise<StuckMintReservation[]> {
    if (limit <= 0) return [];
    const rows = await this.db.query<{
      id: string;
      offer_id: string | number | null;
      user_id: string | null;
      lease_expires_at: string | null;
    }>(
      pgSql`SELECT id,
                   offer_id,
                   user_id,
                   to_char(lease_expires_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS lease_expires_at
            FROM ${this.reservationsTable}
            WHERE status = 'provider_started'
              AND lease_expires_at <= ${cutoff.toISOString()}::timestamptz
              AND ops_alerted_at IS NULL
            ORDER BY lease_expires_at ASC NULLS FIRST, id ASC
            LIMIT ${limit}`,
    );
    return rows.map(
      (row) =>
        ({
          _id: row.id,
          ...(row.offer_id !== null ? { offer_id: Number(row.offer_id) } : {}),
          ...(row.user_id !== null ? { user_id: row.user_id } : {}),
          ...(row.lease_expires_at !== null
            ? { lease_expires_at: new Date(row.lease_expires_at) }
            : {}),
        }) as StuckMintReservation,
    );
  }

  async stampReservationsAlerted(
    ids: readonly string[],
    at: Date,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.db.execute(
      pgSql`UPDATE ${this.reservationsTable}
            SET ops_alerted_at = ${at.toISOString()}::timestamptz
            WHERE id = ANY(${[...new Set(ids)]}::text[])`,
    );
  }

  async offerNamesForIds(
    offerIds: readonly number[],
  ): Promise<AlertSweepOfferName[]> {
    if (offerIds.length === 0) return [];
    const rows = await this.db.query<{
      offer_id: string | number;
      offer_name: string | null;
      offer_name_display: string | null;
    }>(
      pgSql`SELECT offer_id, offer_name, offer_name_display
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${[...new Set(offerIds)]}::bigint[])`,
    );
    return rows.map((row) => ({
      offer_id: Number(row.offer_id),
      ...(row.offer_name !== null ? { offer_name: row.offer_name } : {}),
      ...(row.offer_name_display !== null
        ? { offer_name_display: row.offer_name_display }
        : {}),
    }));
  }

  async untaggedOrderDayCounts(
    from: Date,
    to: Date,
  ): Promise<UntaggedOrderDayBucket[]> {
    const rows = await this.db.query<{
      source: string | null;
      offer_id: string | number | null;
      day: string | null;
      count: string | number;
      offer_name: string | null;
    }>(
      pgSql`WITH tagged AS (
              SELECT source,
                     offer_id,
                     to_char((datetime_conversion AT TIME ZONE ${BANGKOK_ZONE})::date, 'YYYY-MM-DD') AS day,
                     offer_name
              FROM ${this.conversionsTable}
              WHERE (aff_sub1 IS NULL OR aff_sub1 !~ ${MEMBER_TAG_POSTGRES_PATTERN})
                AND (user_id IS NULL OR attribution_source = ${MEMBER_CLAIM_ATTRIBUTION_SOURCE})
                AND datetime_conversion >= ${from.toISOString()}::timestamptz
                AND datetime_conversion < ${to.toISOString()}::timestamptz
            )
            SELECT source,
                   offer_id,
                   day,
                   COUNT(*)::bigint AS count,
                   MAX(offer_name COLLATE "C") AS offer_name
            FROM tagged
            GROUP BY source, offer_id, day`,
    );
    return rows.map((row) => {
      const key: UntaggedOrderDayBucket['_id'] = {};
      if (row.source !== null) key.source = row.source;
      if (row.offer_id !== null) key.offer_id = Number(row.offer_id);
      if (row.day !== null) key.day = row.day;
      return {
        _id: key,
        count: Number(row.count),
        offer_name: row.offer_name ?? null,
      };
    });
  }

  async offerBrandRefs(offerIds: readonly number[]): Promise<OfferBrandRef[]> {
    if (offerIds.length === 0) return [];
    const rows = await this.db.query<{
      offer_id: string | number;
      source: string | null;
      brand_id: string | null;
    }>(
      pgSql`SELECT offer_id, source, brand_id
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${[...offerIds]}::bigint[])`,
    );
    return rows.map((row) => ({
      offer_id: Number(row.offer_id),
      ...(row.source !== null ? { source: row.source } : {}),
      ...(row.brand_id !== null ? { brand_id: row.brand_id } : {}),
    }));
  }
}
