import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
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

/** A row as the direct-`pg` read returns it. */
interface CheckinRow extends Record<string, unknown> {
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

const COLUMNS = pgRaw(
  `id, user_id, day_key, cycle_id, cycle_day, streak_length, points,
   schedule_version, point_idempotency_key, next_day_key, created_at`,
);

/**
 * `DailyCheckinPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6602
 * Part 3, #6529 3A). It does the same as `MongoDailyCheckinAdapter`, one
 * parameterized statement for each call that one sends. `DailyCheckinModule`
 * provides it when `DATA_STORE=postgres` (`daily-checkin-store.providers.ts`,
 * #6529 Part 4); the specs also build it by hand.
 *
 * `schema` is validated via {@link pgTable} before it is written as a quoted
 * identifier. No `search_path` is set: the token's executor is the same
 * connection in every schema.
 *
 * Instants are bound as ISO text cast `::timestamptz` and selected directly as
 * `created_at` (`timestamptz`), which `pg` decodes as exact UTC `Date`
 * instances regardless of session or process TimeZone.
 */
export class DailyCheckinPostgresAdapter extends DailyCheckinPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;
  private readonly qualified: string;
  private readonly fenceTable: PgRawSql;
  private readonly fenceQualified: string;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.table = pgTable('daily_checkins', schema);
    this.qualified = schema ? `"${schema}".daily_checkins` : 'daily_checkins';
    this.fenceTable = pgTable('daily_checkin_first_claim_fences', schema);
    this.fenceQualified = schema
      ? `"${schema}".daily_checkin_first_claim_fences`
      : 'daily_checkin_first_claim_fences';
    this.db = toPgExecutor(connection);
  }

  /**
   * Newest day first. `day_key` is `COLLATE "C"`, so the order and the `<=`
   * bound are MongoDB's byte order on every server. As in the MongoDB adapter,
   * the bound applies whenever `throughDay` is given: an empty string bounds
   * to nothing (the service never passes one). A `limit` that is NaN,
   * infinite, or 0 means no limit, as with MongoDB.
   */
  async findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]> {
    const db = tx ? postgresExecutorOf(tx) : this.db;
    const bound =
      options.throughDay !== undefined
        ? pgSql`AND day_key <= ${options.throughDay}`
        : pgRaw('');
    const limit =
      Number.isFinite(options.limit) && options.limit !== 0
        ? pgSql`LIMIT ${options.limit}`
        : pgRaw('');
    const rows = await db.query<CheckinRow>(
      pgSql`SELECT ${COLUMNS} FROM ${this.table}
            WHERE user_id = ${userId.toHexString()} ${bound}
            ORDER BY day_key DESC ${limit}`,
    );
    return rows.map(toStored);
  }

  async insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void> {
    const db = postgresExecutorOf(tx);
    try {
      await db.execute(
        pgSql`INSERT INTO ${this.table} (${COLUMNS})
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
                ${null},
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
    await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.table} SET next_day_key = ${nextDayKey}
            WHERE id = ${id.toHexString()}`,
    );
  }

  /**
   * One statement through the token's executor that ALWAYS changes the member's
   * fence row: insert it, or add 1 to `claims` when it exists. Never
   * `DO NOTHING`: that would write nothing on a conflict, and a write that
   * does not happen cannot make two runs conflict.
   */
  async fenceFirstClaim(
    userId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<void> {
    await postgresExecutorOf(tx).execute(
      pgSql`INSERT INTO ${this.fenceTable} (user_id, claims)
            VALUES (${userId.toHexString()}, 1)
            ON CONFLICT (user_id)
            DO UPDATE SET claims = ${this.fenceTable}.claims + 1`,
    );
  }

  async listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]> {
    const rows = await this.db.query<CheckinRow>(
      pgSql`SELECT ${COLUMNS} FROM ${this.table}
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
    const deleted = await this.db.execute(
      pgSql`DELETE FROM ${this.table} WHERE user_id = ${userId.toHexString()}`,
    );
    await this.db.execute(
      pgSql`DELETE FROM ${this.fenceTable} WHERE user_id = ${userId.toHexString()}`,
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
   * of at the first claim.
   */
  async ensureStorage(): Promise<void> {
    const row = await this.db.queryOne<{ checkins: boolean; fences: boolean }>(
      pgSql`SELECT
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
    if (!row?.checkins) {
      throw new Error(
        `daily_checkins or its ${DAY_CONSTRAINT} constraint is missing: run migration 0002_daily_checkins.sql`,
      );
    }
    if (!row?.fences) {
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
