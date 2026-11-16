import { empty, raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';

import type { PrismaClient } from '../../prisma/generated/client';
import {
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  DailyCheckinPort,
  type NewDailyCheckin,
  type StoredDailyCheckin,
} from './daily-checkin.port';

/** The unique constraint of one row for each member for each day. */
const DAY_CONSTRAINT = 'uniq_daily_checkin_user_day';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The client the adapter reads and deletes with when no token is given. */
export type DailyCheckinPrisma = Pick<
  PrismaClient,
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
 * The constraint or index a unique violation names, read from the shapes it
 * arrives in:
 * 1. a real driver error, `@prisma/adapter-pg` converts a 23505 into a
 *    driver-adapter error whose `cause.constraint.index` is the name, and
 *    Prisma puts that error at `meta.driverAdapterError` (`P2010` for a raw
 *    statement);
 * 2. a `constraint` property on the error itself (the `pg` error's field);
 * 3. the test helper's redacted error, which the adapter does not recognise as
 *    a driver error, so Prisma keeps only its message, which ends with
 *    `, constraint <name>`.
 * An error that names no constraint gives `undefined`, and the caller then
 * does not treat it as its own duplicate.
 */
export function uniqueViolationName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as {
    constraint?: unknown;
    message?: unknown;
    meta?: {
      driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
    };
  };
  const index = record.meta?.driverAdapterError?.cause?.constraint?.index;
  if (typeof index === 'string') return index;
  if (typeof record.constraint === 'string') return record.constraint;
  if (typeof record.message === 'string') {
    return /, constraint ([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(
      record.message,
    )?.[1];
  }
  return undefined;
}

/**
 * `DailyCheckinPort` on PostgreSQL through Prisma (#6602 Part 3). It does the
 * same as `MongoDailyCheckinAdapter`, one raw statement for each call that one
 * sends, every value a bound parameter. Today only tests build it: no module
 * provides it.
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
  }

  /**
   * Newest day first. `day_key` is `COLLATE "C"`, so the order and the `<=`
   * bound are MongoDB's byte order on every server. As in the MongoDB adapter,
   * the bound applies whenever `throughDay` is given: an empty string bounds
   * to nothing (the service never passes one).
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
    const rows = await client.$queryRaw<CheckinRow[]>(
      sql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
          WHERE user_id = ${userId.toHexString()} ${bound}
          ORDER BY day_key DESC
          LIMIT ${options.limit}`,
    );
    return rows.map(toStored);
  }

  async insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void> {
    const client = postgresClientOf(tx);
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
              ${new Date()}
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

  async listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]> {
    const rows = await this.prisma.$queryRaw<CheckinRow[]>(
      sql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
          WHERE user_id = ${userId.toHexString()}
          ORDER BY day_key ASC`,
    );
    return rows.map(toStored);
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    return Number(
      await this.prisma.$executeRaw(
        sql`DELETE FROM ${this.table} WHERE user_id = ${userId.toHexString()}`,
      ),
    );
  }

  /**
   * The table and its one-row-per-day constraint come from migration 0002, not
   * from the process, and a database role that serves requests may have no
   * right to create tables. So this does not create anything: it checks, in
   * the catalog, that the table has the constraint, and throws when it does
   * not, so a process started before its migration fails at start instead of
   * at the first claim. Never a constant: a no-op would claim a fence that may
   * not exist. Safe to call again; it keeps no state.
   */
  async ensureStorage(): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ present: boolean }[]>(
      sql`SELECT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = ${DAY_CONSTRAINT}
              AND contype = 'u'
              AND conrelid = to_regclass(${this.qualified})
          ) AS present`,
    );
    if (!rows[0]?.present) {
      throw new Error(
        `daily_checkins or its ${DAY_CONSTRAINT} constraint is missing: run migration 0002_daily_checkins.sql`,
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
