import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import {
  PartnerOrderNoticePort,
  type PartnerNoticeAwaitingPullGroup,
  type PartnerNoticeInsert,
  type PartnerNoticeOutcomeCount,
} from './partner-order-notice.port';
import { PARTNER_ORDER_NOTICE_RETENTION_SECONDS } from './schemas/partner-order-notice.schema';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * How a `timestamptz` is read back as UTC text. `@prisma/adapter-pg` 7.10.1
 * and node-pg both mis-read a zone-less timestamp in the process zone, so the
 * adapter never returns that value as a `Date` from the driver. `new Date`
 * parses the text.
 */
const UTC_INSTANT = `to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** The Prisma client members the adapter uses. */
export type PartnerOrderNoticePrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/**
 * `PartnerOrderNoticePort` on PostgreSQL through Prisma's raw client (#6416
 * Part 1b), from `data-access/postgres/migrations/0012_partner_order_notices.sql`.
 * It does the same as `MongoPartnerOrderNoticeAdapter`: one insert, one
 * newest-notice read, and the two aggregates. Today only tests build it: no
 * module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`.
 * Reads select the UTC text above.
 *
 * MongoDB's TTL index drops a notice 365 days after `received_at`. Nothing
 * here deletes. Every read skips a row older than that, which is what a read
 * sees once the TTL monitor has run. The cutoff is the application clock
 * (`Date.now()` minus `PARTNER_ORDER_NOTICE_RETENTION_SECONDS`), bound as
 * `timestamptz`. A spec freezes JavaScript's `Date` and leaves the database
 * clock where it is, so the cutoff is this bound value. The window is
 * `[from, to)`: `from` inclusive, `to` exclusive, as the MongoDB `$gte` /
 * `$lt` pair is.
 *
 * The partner predicate is `WHERE partner = $1` in front of
 * `GROUP BY partner, ...`. Dropping `partner` from that `GROUP BY` is then
 * equivalent: the `WHERE` has already kept one partner, so grouping by
 * outcome or conversion id alone returns the same rows. A dropped `WHERE`,
 * a prefix match and case folding each change the answer. `latestReceivedAt`
 * and both aggregates are an equality on `partner` plus a `received_at`
 * range, and use `idx_partner_order_notices_partner_received_at`.
 */
export class PostgresPartnerOrderNoticeAdapter extends PartnerOrderNoticePort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: PartnerOrderNoticePrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".partner_order_notices` : 'partner_order_notices',
    );
  }

  /** Inserts `row` as given. A store failure throws. */
  async insert(row: PartnerNoticeInsert): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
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
    const rows = await this.prisma.$queryRaw<Array<{ received_at: unknown }>>(
      sql`SELECT ${raw(UTC_INSTANT)} AS received_at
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
    const rows = await this.prisma.$queryRaw<
      Array<{ _id: unknown; count: unknown }>
    >(
      sql`SELECT outcome AS _id, count(*)::int AS count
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
    const rows = await this.prisma.$queryRaw<
      Array<{ _id: unknown; count: unknown; latest_at: unknown }>
    >(
      sql`SELECT conversion_id AS _id,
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
