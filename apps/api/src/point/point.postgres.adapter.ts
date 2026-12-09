import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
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

type PointCompatClient = Pick<PostgresTransactionClient, '$queryRaw'>;
type PointConnection = PgConnection | PointCompatClient;

type IdKind = 'objectid' | 'string';

/**
 * A row as the direct-`pg` read returns it. `double precision` comes back as a
 * JS number, exactly (the contract run checks 0.1+0.2, 5e-324, Number.MAX_VALUE
 * and both infinities). `created_at` and `updated_at` are `timestamptz`, which
 * `pg` decodes as exact UTC `Date` instances regardless of session TimeZone.
 */
interface PointRow extends Record<string, unknown> {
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

const SELECT_COLUMNS = pgRaw(
  `id, user_id, user_id_kind, referral_id, referral_id_kind,
   point, conversion_id, type, action, idempotency_key,
   created_at, updated_at`,
);

function isCompatQueryClient(
  connection: PointConnection,
): connection is PointCompatClient {
  return (
    typeof connection === 'object' &&
    connection !== null &&
    '$queryRaw' in connection &&
    typeof connection.$queryRaw === 'function'
  );
}

function toPointExecutor(connection: PointConnection): PgQueryExecutor {
  if (isCompatQueryClient(connection)) {
    return {
      query: <T extends Record<string, unknown> = Record<string, unknown>>(
        stmt: PgSqlFragment,
      ) => connection.$queryRaw<T[]>(stmt),
      queryOne: async <
        T extends Record<string, unknown> = Record<string, unknown>,
      >(
        stmt: PgSqlFragment,
      ) => {
        const rows = await connection.$queryRaw<T[]>(stmt);
        return rows[0] ?? null;
      },
      execute: async (stmt: PgSqlFragment) => {
        const rows = await connection.$queryRaw<unknown[]>(stmt);
        return rows.length;
      },
    };
  }
  return toPgExecutor(connection);
}

/**
 * `PointPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6602 Part 4,
 * #6529 3A). It does what `MongoPointAdapter` does, one parameterized
 * statement for each call that one sends.
 *
 * `schema` is validated via {@link pgTable} before it is written as a quoted
 * identifier. No `search_path` is set.
 *
 * Amounts: `point` and `conversion_id` are `double precision`. Read through
 * `pg`, a double is a JS number. Written, a number is bound as its JS text
 * (`String(n)`, which Postgres reads exactly, `Infinity` included) with a
 * `::float8` cast so `NaN` reaches the table's CHECK (23514,
 * point_point_not_nan) and `Infinity` / `-Infinity` survive as floats. `-0` is
 * stored as `0`: `String(-0)` is `'0'`, so the sign is lost before the server
 * sees the value (pinned in the contract spec as a known difference).
 */
export class PointPostgresAdapter extends PointPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;
  /**
   * Kept under `prisma` so existing `daily-checkin` DI/boot specs that check
   * identity against `postgresTransactionClient.open(pool)` stay compatible
   * while queries execute via `pg-sql.ts`.
   */
  private readonly prisma: PointConnection;

  constructor(connection: PointConnection, schema?: string) {
    super();
    this.prisma = connection;
    this.db = toPointExecutor(connection);
    this.table = pgTable('points', schema);
  }

  async findByKey(
    key: string,
    tx?: TransactionToken,
  ): Promise<StoredPoint | null> {
    assertPointKey(key);
    const db = tx ? postgresExecutorOf(tx) : this.db;
    // `> ''` repeats the partial index's filter so the planner can use the
    // index (the counterpart of `pointLedgerKeyFilter`). It matches nothing
    // more: the key is a non-empty string.
    const row = await db.queryOne<PointRow>(
      pgSql`SELECT ${SELECT_COLUMNS} FROM ${this.table}
            WHERE idempotency_key = ${key} AND idempotency_key > ''
            LIMIT 1`,
    );
    return row ? toStored(row) : null;
  }

  async insert(row: NewPoint, tx: TransactionToken): Promise<StoredPoint> {
    assertPointKey(row.idempotency_key);
    const user = encodeId(row.user_id, 'user_id');
    const referral =
      row.referral_id === undefined
        ? null
        : encodeId(row.referral_id, 'referral_id');
    // Set once, from the application clock, as Mongoose does. Bound as ISO
    // text with its `Z` and cast `::timestamptz`.
    const now = new Date().toISOString();
    const db = postgresExecutorOf(tx);
    try {
      const saved = await db.queryOne<PointRow>(
        pgSql`INSERT INTO ${this.table} (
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
                ${now}::timestamptz,
                ${now}::timestamptz
              )
              RETURNING ${SELECT_COLUMNS}`,
      );
      if (!saved) {
        throw new Error('INSERT INTO points RETURNING returned no row');
      }
      return toStored(saved);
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
