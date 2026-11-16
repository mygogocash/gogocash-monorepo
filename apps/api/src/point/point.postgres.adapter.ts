import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';

import type { PrismaClient } from '../../prisma/generated/client';
import {
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  assertPointKey,
  PointKeyTakenError,
  PointPort,
  type NewPoint,
  type StoredPoint,
} from './point.port';

/** The name of the unique index on `idempotency_key` (migration 0003). */
const KEY_INDEX_NAME = 'uniq_point_idempotency_key';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The client the adapter reads with when no token is given. */
export type PointPrisma = Pick<PrismaClient, '$queryRaw'>;

type IdKind = 'objectid' | 'string';

/**
 * A row as the raw read returns it. `double precision` comes back from
 * Prisma's raw API as a JS number, exactly (the contract run checks 0.1+0.2,
 * 5e-324, Number.MAX_VALUE and both infinities). `created_at` and `updated_at`
 * are read as UTC wall time: see `SELECT_COLUMNS`.
 */
interface PointRow {
  id: string;
  user_id: string;
  user_id_kind: IdKind;
  referral_id: string | null;
  referral_id_kind: IdKind | null;
  point: number;
  conversion_id: number | null;
  type: string;
  action: string;
  idempotency_key: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

/**
 * `timestamptz` is read as `AT TIME ZONE 'UTC'` (a `timestamp`): Prisma's raw
 * API gives a `timestamptz` back as the wall time of the session's TimeZone
 * read as UTC, which shifts it by the offset whenever the server's TimeZone is
 * not UTC (seen on a server set to Asia/Bangkok: 05:00Z came back as 12:00Z).
 */
const SELECT_COLUMNS = raw(
  `id, user_id, user_id_kind, referral_id, referral_id_kind,
   point, conversion_id, type, action, idempotency_key,
   created_at AT TIME ZONE 'UTC' AS created_at,
   updated_at AT TIME ZONE 'UTC' AS updated_at`,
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
 * `PointPort` on PostgreSQL through Prisma (#6602 Part 4). It does what
 * `MongoPointAdapter` does, one raw statement for each call that one sends,
 * every value a bound parameter. Today only tests build it: no module
 * provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 * No `search_path` is set.
 *
 * Amounts: `point` and `conversion_id` are `double precision`. Read raw, a
 * double is a JS number. Written, a number is NOT bound as a number: Prisma's
 * raw API sends NaN or an infinity as null (a NOT NULL violation, 23502, in
 * place of the stored infinity MongoDB keeps). So it goes in as its JS text
 * (`String(n)`, which Postgres reads exactly, `Infinity` included) with a
 * `::float8` cast. NaN is refused by the table's CHECK. `-0` is stored as `0`,
 * as with `pg`.
 */
export class PointPostgresAdapter extends PointPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: PointPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(schema ? `"${schema}".points` : 'points');
  }

  async findByKey(
    key: string,
    tx?: TransactionToken,
  ): Promise<StoredPoint | null> {
    assertPointKey(key);
    const client = tx ? postgresClientOf(tx) : this.prisma;
    // `> ''` repeats the partial index's filter so the planner can use the
    // index (the counterpart of `pointLedgerKeyFilter`). It matches nothing
    // more: the key is a non-empty string.
    const rows = await client.$queryRaw<PointRow[]>(
      sql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
          WHERE idempotency_key = ${key} AND idempotency_key > ''
          LIMIT 1`,
    );
    return rows[0] ? toStored(rows[0]) : null;
  }

  async insert(row: NewPoint, tx: TransactionToken): Promise<StoredPoint> {
    assertPointKey(row.idempotency_key);
    const user = encodeId(row.user_id, 'user_id');
    const referral =
      row.referral_id === undefined
        ? null
        : encodeId(row.referral_id, 'referral_id');
    // Set once, from the application clock, as Mongoose does.
    const now = new Date();
    const client = postgresClientOf(tx);
    try {
      const saved = await client.$queryRaw<PointRow[]>(
        sql`INSERT INTO ${this.table} (
              id, user_id, user_id_kind, referral_id, referral_id_kind,
              point, conversion_id, type, action, idempotency_key,
              created_at, updated_at
            ) VALUES (
              ${new Types.ObjectId().toHexString()},
              ${user.id},
              ${user.kind},
              ${referral?.id ?? null},
              ${referral?.kind ?? null},
              ${String(row.point)}::float8,
              ${row.conversion_id === undefined ? null : String(row.conversion_id)}::float8,
              ${row.type},
              ${row.action},
              ${row.idempotency_key},
              ${now},
              ${now}
            )
            RETURNING ${SELECT_COLUMNS}`,
      );
      return toStored(saved[0]);
    } catch (error) {
      // The server has aborted the transaction. Poison the token so a caller
      // that swallows this error still cannot commit.
      if (
        isPostgresUniqueViolation(error) &&
        uniqueViolationName(error) === KEY_INDEX_NAME
      ) {
        postgresDuplicateIn(tx, error);
        throw new PointKeyTakenError({ cause: error });
      }
      throw error;
    }
  }
}

/**
 * An id as the table keeps it. The Mongoose paths are Mixed, so an ObjectId
 * and a string are both kept as given, with their kind. Any other value is
 * refused: stricter than MongoDB, which would store a number or an object.
 */
function encodeId(value: unknown, field: string): { id: string; kind: IdKind } {
  if (typeof value === 'string') return { id: value, kind: 'string' };
  if ((value as { _bsontype?: unknown } | null)?._bsontype === 'ObjectId') {
    return { id: (value as Types.ObjectId).toHexString(), kind: 'objectid' };
  }
  throw new TypeError(`${field} must be an ObjectId or a string`);
}

function decodeId(id: string, kind: IdKind): Types.ObjectId {
  // A string id comes back as the string, as MongoDB gives it; the port's
  // type says ObjectId and the contract pins this.
  return kind === 'objectid'
    ? new Types.ObjectId(id)
    : (id as unknown as Types.ObjectId);
}

/**
 * The plain row MongoDB's read gives: ids as stored, an absent field as an
 * absent key (not null), no store-only field.
 */
function toStored(row: PointRow): StoredPoint {
  const {
    id,
    user_id,
    user_id_kind,
    referral_id,
    referral_id_kind,
    point,
    conversion_id,
    type,
    action,
    idempotency_key,
    created_at,
    updated_at,
  } = row;
  return {
    _id: new Types.ObjectId(id),
    user_id: decodeId(user_id, user_id_kind),
    ...(referral_id === null || referral_id_kind === null
      ? {}
      : { referral_id: decodeId(referral_id, referral_id_kind) }),
    ...(conversion_id === null ? {} : { conversion_id }),
    point,
    type,
    action,
    ...(idempotency_key === null ? {} : { idempotency_key }),
    ...(created_at === null ? {} : { createdAt: created_at }),
    ...(updated_at === null ? {} : { updatedAt: updated_at }),
  };
}
