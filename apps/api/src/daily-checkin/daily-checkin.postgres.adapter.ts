import { empty, raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';

import {
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  DailyCheckinPort,
  type NewDailyCheckin,
  type StoredDailyCheckin,
} from './daily-checkin.port';

/** The unique constraint of one row for each member for each day. */
const DAY_CONSTRAINT = 'uniq_daily_checkin_user_day';
/** The key of the first-claim fence: one row for each member (migration 0004). */
const FENCE_CONSTRAINT = 'uniq_daily_checkin_fence_user';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The client the adapter reads and deletes with when no token is given. */
export type DailyCheckinPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/**
 * A row as the raw read returns it. Prisma's raw API hands back `int4` as a
 * number and a `timestamp` as a `Date`, so these columns need no cast.
 */
interface CheckinRow {
  id: string;
  user_id: string;
  day_key: string;
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  points: number;
  schedule_version: string;
  point_idempotency_key: string;
  next_day_key: string | null;
  created_at: Date | null;
}

const NAMES = `id, user_id, day_key, cycle_id, cycle_day, streak_length, points,
   schedule_version, point_idempotency_key, next_day_key, created_at`;
/** The columns to write, in the order of the VALUES list. */
const INSERT_COLUMNS = raw(NAMES);
/**
 * The columns to read. `created_at` is read as UTC wall time
 * (`AT TIME ZONE 'UTC'`, a `timestamp`): Prisma's raw API gives a `timestamptz`
 * back as the wall time of the session's TimeZone read as UTC, which shifts it
 * by the offset whenever the server's TimeZone is not UTC (checked on a server
 * set to Asia/Bangkok: 05:00Z came back as 12:00Z).
 */
const SELECT_COLUMNS = raw(
  NAMES.replace('created_at', `created_at AT TIME ZONE 'UTC' AS created_at`),
);

/**
 * `DailyCheckinPort` on PostgreSQL through Prisma (#6602 Part 3). It does the
 * same as `MongoDailyCheckinAdapter`, one raw statement for each call that one
 * sends, every value a bound parameter. `DailyCheckinModule` provides it when
 * `DATA_STORE=postgres` (`daily-checkin-store.providers.ts`, #6529 Part 4);
 * the specs also build it by hand.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 * No `search_path` is set: the token's client is the same client in every
 * schema.
 */
export class DailyCheckinPostgresAdapter extends DailyCheckinPort {
  private readonly table: ReturnType<typeof raw>;
  private readonly qualified: string;
  private readonly fenceTable: ReturnType<typeof raw>;
  private readonly fenceQualified: string;

  constructor(
    private readonly prisma: DailyCheckinPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.qualified = schema ? `"${schema}".daily_checkins` : 'daily_checkins';
    this.table = raw(this.qualified);
    this.fenceQualified = schema
      ? `"${schema}".daily_checkin_first_claim_fences`
      : 'daily_checkin_first_claim_fences';
    this.fenceTable = raw(this.fenceQualified);
  }

  /**
   * Newest day first. `day_key` is `COLLATE "C"`, so the order and the `<=`
   * bound are MongoDB's byte order on every server. As in the MongoDB adapter,
   * the bound applies whenever `throughDay` is given: an empty string bounds
   * to nothing (the service never passes one). A `limit` that is NaN or
   * infinite means no limit, as with MongoDB: Mongoose casts it to `null` and
   * the driver then sends none. It is left out of the statement here, and not
   * bound, because Prisma's JSON parameters turn NaN and Infinity into null.
   * A `limit` of 0 means no limit too: that is MongoDB's `.limit(0)`, where
   * SQL's `LIMIT 0` would answer no rows.
   */
  async findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]> {
    const client = tx ? postgresClientOf(tx) : this.prisma;
    const bound =
      options.throughDay !== undefined
        ? sql`AND day_key <= ${options.throughDay}`
        : empty;
    const limit =
      Number.isFinite(options.limit) && options.limit !== 0
        ? sql`LIMIT ${options.limit}`
        : empty;
    const rows = await client.$queryRaw<CheckinRow[]>(
      sql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
          WHERE user_id = ${userId.toHexString()} ${bound}
          ORDER BY day_key DESC ${limit}`,
    );
    return rows.map(toStored);
  }

  async insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void> {
    const client = postgresClientOf(tx);
    // The instant is bound as ISO text with its `Z` and cast, never as a
    // `Date`: `@prisma/adapter-pg` 7.10.1 sends a `Date` as the UTC wall time
    // with no offset, which the server reads in the session's TimeZone (under
    // Asia/Bangkok the stored instant came out 7 hours early, under
    // America/New_York 5 hours late).
    try {
      await client.$executeRaw(
        sql`INSERT INTO ${this.table} (${INSERT_COLUMNS})
            VALUES (
              ${new Types.ObjectId().toHexString()},
              ${row.user_id.toHexString()},
              ${row.day_key},
              ${row.cycle_id},
              ${row.cycle_day},
              ${row.streak_length},
              ${row.points},
              ${row.schedule_version},
              ${row.point_idempotency_key},
              NULL,
              ${new Date().toISOString()}::timestamptz
            )`,
      );
    } catch (error) {
      // The server has aborted the transaction. Poison the token so a caller
      // that swallows this error still cannot commit.
      if (
        isPostgresUniqueViolation(error) &&
        uniqueViolationName(error) === DAY_CONSTRAINT
      ) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  /** Zero rows matched is not an error, as with MongoDB's `updateOne`. */
  async recordSuccessor(
    id: Types.ObjectId,
    nextDayKey: string,
    tx: TransactionToken,
  ): Promise<void> {
    await postgresClientOf(tx).$executeRaw(
      sql`UPDATE ${this.table} SET next_day_key = ${nextDayKey}
          WHERE id = ${id.toHexString()}`,
    );
  }

  /**
   * One statement through the token's client that ALWAYS changes the member's
   * fence row: insert it, or add 1 to `claims` when it exists. Never
   * `DO NOTHING`: that would write nothing on a conflict, and a write that
   * does not happen cannot make two runs conflict.
   *
   * Two first claims for one member, both open at REPEATABLE READ (the
   * transaction adapter's level) with snapshots that predate either write:
   * - the first statement inserts the row (uncommitted);
   * - the second blocks on it (the unique check waits for the first to end);
   * - when the first commits, the second's `ON CONFLICT DO UPDATE` finds a row
   *   version its snapshot cannot see, and PostgreSQL refuses with SQLSTATE
   *   40001 (could not serialize access due to concurrent update). The
   *   transaction adapter re-runs the loser, whose new snapshot sees the
   *   winner's check-in row, so it plans from it;
   * - if the first rolls back instead, the second inserts the row itself.
   * It is never a unique violation (23505): `ON CONFLICT` takes that arbiter
   * path, so no duplicate ends the run. The tests measure this, they do not
   * assume it.
   *
   * A claim that already has an earlier row never calls this.
   */
  async fenceFirstClaim(
    userId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<void> {
    await postgresClientOf(tx).$executeRaw(
      sql`INSERT INTO ${this.fenceTable} (user_id, claims)
          VALUES (${userId.toHexString()}, 1)
          ON CONFLICT (user_id)
          DO UPDATE SET claims = ${this.fenceTable}.claims + 1`,
    );
  }

  async listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]> {
    const rows = await this.prisma.$queryRaw<CheckinRow[]>(
      sql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
          WHERE user_id = ${userId.toHexString()}
          ORDER BY day_key ASC`,
    );
    return rows.map(toStored);
  }

  /**
   * Deletes the member's check-in rows and then their fence row, as the
   * MongoDB adapter does, and returns the number of CHECK-IN rows deleted (the
   * fence row is not counted).
   */
  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    const deleted = Number(
      await this.prisma.$executeRaw(
        sql`DELETE FROM ${this.table} WHERE user_id = ${userId.toHexString()}`,
      ),
    );
    await this.prisma.$executeRaw(
      sql`DELETE FROM ${this.fenceTable} WHERE user_id = ${userId.toHexString()}`,
    );
    return deleted;
  }

  /**
   * The tables and their keys come from migrations 0002 and 0004, not from
   * the process, and a database role that serves requests may have no right to
   * create tables. So this does not create anything: it checks, in the
   * catalog, that the check-in table has its one-row-per-day constraint and
   * the fence table its one-row-per-member key, and throws when either is
   * missing, so a process started before its migration fails at start instead
   * of at the first claim. Never a constant: a no-op would claim a fence that
   * may not exist. Safe to call again; it keeps no state.
   */
  async ensureStorage(): Promise<void> {
    const rows = await this.prisma.$queryRaw<
      { checkins: boolean; fences: boolean }[]
    >(
      sql`SELECT
            EXISTS (
              SELECT 1 FROM pg_constraint
              WHERE conname = ${DAY_CONSTRAINT}
                AND contype = 'u'
                AND conrelid = to_regclass(${this.qualified})
            ) AS checkins,
            EXISTS (
              SELECT 1 FROM pg_constraint
              WHERE conname = ${FENCE_CONSTRAINT}
                AND contype = 'p'
                AND conrelid = to_regclass(${this.fenceQualified})
            ) AS fences`,
    );
    if (!rows[0]?.checkins) {
      throw new Error(
        `daily_checkins or its ${DAY_CONSTRAINT} constraint is missing: run migration 0002_daily_checkins.sql`,
      );
    }
    if (!rows[0]?.fences) {
      throw new Error(
        `daily_checkin_first_claim_fences or its ${FENCE_CONSTRAINT} key is missing: run migration 0004_daily_checkin_first_claim_fences.sql`,
      );
    }
  }
}

/**
 * The plain row MongoDB's lean read gives: ids as ObjectId, an absent field
 * as an absent key (not null), no store-only column.
 */
function toStored(row: CheckinRow): StoredDailyCheckin {
  const { id, user_id, next_day_key, created_at, ...rest } = row;
  return {
    _id: new Types.ObjectId(id),
    user_id: new Types.ObjectId(user_id),
    ...rest,
    ...(next_day_key === null ? {} : { next_day_key }),
    ...(created_at === null ? {} : { createdAt: created_at }),
  };
}
