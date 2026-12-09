import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import {
  PartnerOrderNoticePort,
  type PartnerNoticeAwaitingPullGroup,
  type PartnerNoticeInsert,
  type PartnerNoticeOutcomeCount,
} from './partner-order-notice.port';
import { PARTNER_ORDER_NOTICE_RETENTION_SECONDS } from './schemas/partner-order-notice.schema';

/**
 * How a `timestamptz` is read back as UTC text. `new Date` parses the text.
 */
const UTC_INSTANT = `to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * `PartnerOrderNoticePort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * #6416 Part 1b, #6529 3A), from
 * `data-access/postgres/migrations/0012_partner_order_notices.sql`.
 * It does the same as `MongoPartnerOrderNoticeAdapter`: one insert, one
 * newest-notice read, and the two aggregates.
 */
export class PostgresPartnerOrderNoticeAdapter extends PartnerOrderNoticePort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('partner_order_notices', schema);
  }

  /** Inserts `row` as given. A store failure throws. */
  async insert(row: PartnerNoticeInsert): Promise<void> {
    await this.db.execute(
      pgSql`INSERT INTO ${this.table}
              (received_at, partner, outcome, reason, conversion_id, offer_id,
               conversion_status)
            VALUES (
              ${row.received_at.toISOString()}::timestamptz,
              ${row.partner},
              ${row.outcome},
              ${row.reason},
              ${row.conversion_id ?? null},
              ${row.offer_id ?? null},
              ${row.conversion_status ?? null}
            )`,
    );
  }

  /** Newest `received_at` for this exact partner, or null. */
  async latestReceivedAt(partner: string): Promise<Date | null> {
    const rows = await this.db.query<{ received_at: unknown }>(
      pgSql`SELECT ${pgRaw(UTC_INSTANT)} AS received_at
            FROM ${this.table}
            WHERE partner = ${partner}
              AND received_at >= ${retentionCutoffIso()}::timestamptz
            ORDER BY received_at DESC, id DESC
            LIMIT 1`,
    );
    const row = rows[0];
    if (row === undefined) return null;
    return instant(row.received_at);
  }

  /** Notices from this exact partner in `[from, to)`, grouped by outcome. */
  async outcomeCounts(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeOutcomeCount[]> {
    const rows = await this.db.query<{ _id: unknown; count: unknown }>(
      pgSql`SELECT outcome AS _id, count(*)::int AS count
            FROM ${this.table}
            WHERE partner = ${partner}
              AND received_at >= ${from.toISOString()}::timestamptz
              AND received_at < ${to.toISOString()}::timestamptz
              AND received_at >= ${retentionCutoffIso()}::timestamptz
            GROUP BY partner, outcome`,
    );
    return rows.map((row) => ({ _id: row._id, count: countOf(row.count) }));
  }

  /**
   * Awaiting-pull notices from this exact partner in `[from, to)`, grouped
   * by conversion id. A missing conversion id is the null group.
   */
  async awaitingPullGroups(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeAwaitingPullGroup[]> {
    const rows = await this.db.query<{
      _id: unknown;
      count: unknown;
      latest_at: unknown;
    }>(
      pgSql`SELECT conversion_id AS _id,
                   count(*)::int AS count,
                   to_char(max(received_at) AT TIME ZONE 'UTC',
                           'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS latest_at
            FROM ${this.table}
            WHERE partner = ${partner}
              AND received_at >= ${from.toISOString()}::timestamptz
              AND received_at < ${to.toISOString()}::timestamptz
              AND received_at >= ${retentionCutoffIso()}::timestamptz
              AND outcome = 'dropped'
              AND reason = ${POSTBACK_AWAITS_PULL_NOTICE_REASON}
            GROUP BY partner, conversion_id`,
    );
    return rows.map((row) => ({
      _id: row._id ?? null,
      count: countOf(row.count),
      latest_at: instant(row.latest_at),
    }));
  }
}

/**
 * Oldest `received_at` a read still returns, as UTC text. The 365 days are
 * the schema's retention constant, measured from `Date.now()` (the clock the
 * caller can freeze), and bound as `timestamptz`.
 */
function retentionCutoffIso(): string {
  return new Date(
    Date.now() - PARTNER_ORDER_NOTICE_RETENTION_SECONDS * 1000,
  ).toISOString();
}

function instant(value: unknown): Date {
  if (typeof value !== 'string') {
    throw new Error('a notice time came back as text');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error('a notice time came back unreadable');
  }
  return date;
}

function countOf(value: unknown): number {
  const count =
    typeof value === 'bigint'
      ? Number(value)
      : typeof value === 'number' || typeof value === 'string'
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(count)) {
    throw new Error('a notice count is a whole number');
  }
  return count;
}
