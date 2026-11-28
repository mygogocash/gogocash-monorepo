import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import {
  PartnerOrderNoticePort,
  type PartnerNoticeAwaitingPullGroup,
  type PartnerNoticeInsert,
  type PartnerNoticeOutcomeCount,
} from './partner-order-notice.port';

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
 * Part 1b), from `data-access/postgres/migrations/0010_partner_order_notices.sql`.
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
 * sees once the TTL monitor has run. The window is `[from, to)`: `from`
 * inclusive, `to` exclusive, as the MongoDB `$gte` / `$lt` pair is.
 *
 * The partner predicate on the two aggregates is `HAVING bool_and(partner =
 * $1)` after `GROUP BY partner, ...`. A `GROUP BY` that drops `partner`
 * mixes partners into one group and the `HAVING` rejects that group, so the
 * answer loses the row. `WHERE partner = $1` in front of the same `GROUP BY`
 * would hide that mistake: with one partner left, grouping by outcome alone
 * returns the same rows. The range scan uses
 * `idx_partner_order_notices_received_at`. `latestReceivedAt` is an equality
 * on `partner` plus `received_at >= now() - 365 days`, ordered newest first,
 * and uses `idx_partner_order_notices_partner_received_at`.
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
            AND received_at >= now() - interval '365 days'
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
          WHERE received_at >= ${from.toISOString()}::timestamptz
            AND received_at < ${to.toISOString()}::timestamptz
            AND received_at >= now() - interval '365 days'
          GROUP BY partner, outcome
          HAVING bool_and(partner = ${partner})`,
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
          WHERE received_at >= ${from.toISOString()}::timestamptz
            AND received_at < ${to.toISOString()}::timestamptz
            AND received_at >= now() - interval '365 days'
            AND outcome = 'dropped'
            AND reason = ${POSTBACK_AWAITS_PULL_NOTICE_REASON}
          GROUP BY partner, conversion_id
          HAVING bool_and(partner = ${partner})`,
    );
    return rows.map((row) => ({
      _id: row._id ?? null,
      count: countOf(row.count),
      latest_at: instant(row.latest_at),
    }));
  }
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
