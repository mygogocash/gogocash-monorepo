import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  TrackingLinksPort,
  type TrackingLinkCriteria,
  type TrackingLinkOfferNameRow,
  type TrackingLinkRow,
} from './tracking-links.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

type TrackingLinkPgRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  member_id: string | null;
  member_email: string | null;
  offer_id: string | number | null;
  offer_id_text: string | null;
  offer_id_kind: string | null;
  merchant_id: string | number | null;
  deeplink: string | null;
  source: string | null;
  source_kind: string | null;
  source_number: number | null;
  click_date_kind: string | null;
  click_date_utc: string[] | null;
  created_at: string | null;
  updated_at: string | null;
};

type OfferNamePgRow = {
  id: string;
  offer_id: string | number;
  offer_name: string | null;
};

function normalizeObjectId(hex: string): string {
  if (!OBJECT_ID_HEX.test(hex)) {
    throw new Error(`Invalid ObjectId hex string: ${hex}`);
  }
  return hex.toLowerCase();
}

function buildWhere(criteria: TrackingLinkCriteria): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  if (criteria.memberId !== null) {
    const memberId = normalizeObjectId(criteria.memberId);
    clauses.push(
      pgSql`d.user_id_kind = 'objectid' AND d.user_id = ${memberId}`,
    );
  }
  if (criteria.search !== null) {
    const { search } = criteria;
    const or: PgSqlFragment[] = [
      pgSql`(d.source_kind = 'string' AND d.source = ${search.source})`,
    ];
    if (search.memberId !== null) {
      const searchMemberId = normalizeObjectId(search.memberId);
      or.push(
        pgSql`(d.user_id_kind = 'objectid' AND d.user_id = ${searchMemberId})`,
      );
    }
    if (search.emailMemberIds.length > 0) {
      const emailIds = search.emailMemberIds.map(normalizeObjectId);
      or.push(
        pgSql`(d.user_id_kind = 'objectid' AND d.user_id = ANY(${emailIds}::text[]))`,
      );
    }
    clauses.push(pgSql`(${pgJoin(or, ' OR ')})`);
  }
  if (criteria.scopeMemberIds !== null) {
    if (criteria.scopeMemberIds.length === 0) {
      clauses.push(pgSql`FALSE`);
    } else {
      const scopeIds = criteria.scopeMemberIds.map(normalizeObjectId);
      clauses.push(
        pgSql`d.user_id_kind = 'objectid' AND d.user_id = ANY(${scopeIds}::text[])`,
      );
    }
  }
  return clauses.length > 0
    ? pgSql`WHERE ${pgJoin(clauses, ' AND ')}`
    : pgSql``;
}

function mapTrackingLinkRow(row: TrackingLinkPgRow): TrackingLinkRow {
  const out: TrackingLinkRow = { _id: row.id };

  if (row.user_id_kind === 'null') {
    out.user_id = null;
  } else if (row.user_id_kind === 'objectid' || row.user_id_kind === 'string') {
    if (row.member_id === null) {
      out.user_id = null;
    } else {
      out.user_id =
        row.member_email !== null
          ? { _id: row.member_id, email: row.member_email }
          : { _id: row.member_id };
    }
  }

  if (row.offer_id_kind === 'number' && row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  }
  if (row.merchant_id !== null) {
    (out as Record<string, unknown>).merchant_id = Number(row.merchant_id);
  }
  if (row.deeplink !== null) {
    out.deeplink = row.deeplink;
  }
  if (row.source_kind === 'string' && row.source !== null) {
    out.source = row.source;
  }
  if (row.click_date_kind === 'array' && row.click_date_utc !== null) {
    out.click_date = row.click_date_utc.map((iso) => new Date(iso));
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }

  return out;
}

/**
 * `TrackingLinksPort` backed directly by PostgreSQL (`0027_deeplinks.sql`,
 * `0005_core_users.sql`, `0033_offers.sql`).
 */
export class PostgresTrackingLinksAdapter extends TrackingLinksPort {
  private readonly db: PgQueryExecutor;
  private readonly deeplinksTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.usersTable = pgTable('users', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async listLinks(
    criteria: TrackingLinkCriteria,
    page: number,
    limit: number,
  ): Promise<TrackingLinkRow[]> {
    const where = buildWhere(criteria);
    const safeLimit = Math.max(0, Math.trunc(limit));
    const safeOffset = Math.max(0, (Math.trunc(page) - 1) * safeLimit);

    const rows = await this.db.query<TrackingLinkPgRow>(pgSql`
      SELECT
        d.id,
        d.user_id,
        d.user_id_kind,
        u.id AS member_id,
        u.email AS member_email,
        d.offer_id,
        d.offer_id_text,
        d.offer_id_kind,
        d.merchant_id,
        d.deeplink,
        d.source,
        d.source_kind,
        d.source_number,
        d.click_date_kind,
        CASE
          WHEN d.click_date_kind = 'array' THEN COALESCE(
            (
              SELECT array_agg(
                to_char(dt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                ORDER BY ord
              )
              FROM unnest(d.click_date) WITH ORDINALITY AS elem(dt, ord)
            ),
            ARRAY[]::text[]
          )
          ELSE NULL
        END AS click_date_utc,
        to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
        to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
      FROM ${this.deeplinksTable} d
      LEFT JOIN ${this.usersTable} u
        ON d.user_id_kind IN ('objectid', 'string')
       AND u.id = d.user_id
      ${where}
      ORDER BY d.updated_at DESC NULLS LAST, d.id ASC
      LIMIT ${safeLimit}
      OFFSET ${safeOffset}
    `);

    return rows.map(mapTrackingLinkRow);
  }

  async countLinks(criteria: TrackingLinkCriteria): Promise<number> {
    const where = buildWhere(criteria);
    const row = await this.db.queryOne<{ count: string | number }>(pgSql`
      SELECT COUNT(*)::bigint AS count
      FROM ${this.deeplinksTable} d
      ${where}
    `);
    return Number(row?.count ?? 0);
  }

  async offerNames(
    offerIds: readonly number[],
  ): Promise<TrackingLinkOfferNameRow[]> {
    if (offerIds.length === 0) return [];
    const bound = offerIds.map((id) => String(Math.trunc(id)));
    const rows = await this.db.query<OfferNamePgRow>(pgSql`
      SELECT id, offer_id, offer_name
      FROM ${this.offersTable}
      WHERE offer_id = ANY(${bound}::bigint[])
    `);
    return rows.map((row) => {
      const out: TrackingLinkOfferNameRow & { _id: string } = {
        _id: row.id,
        offer_id: Number(row.offer_id),
      };
      if (row.offer_name !== null) {
        out.offer_name = row.offer_name;
      }
      return out;
    });
  }
}
