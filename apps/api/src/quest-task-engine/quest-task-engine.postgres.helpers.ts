import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  toPgExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Projects a `timestamptz` column as an ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.MSZ`)
 * independent of PostgreSQL's session `TimeZone`.
 */
export function utcIsoSelect(columnExpr: string, alias: string): PgSqlFragment {
  return pgSql`to_char(${pgRaw(columnExpr)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${pgRaw(alias)}`;
}

/**
 * Binds a JS Date (or ISO string / epoch ms) as a UTC `timestamptz` parameter.
 */
export function utcDateBind(value: Date | string | number): PgSqlFragment {
  const date = value instanceof Date ? value : new Date(value);
  return pgSql`${date.toISOString()}::timestamptz`;
}

/**
 * Binds a nullable Date parameter as either UTC `timestamptz` or typed SQL NULL.
 */
export function utcDateOrNullBind(
  value: Date | string | number | null | undefined,
): PgSqlFragment {
  if (value === null || value === undefined) {
    return pgSql`NULL::timestamptz`;
  }
  return utcDateBind(value);
}

/**
 * Parses a timestamp column projected via {@link utcIsoSelect} (or a `Date`)
 * into a JS `Date`, or `undefined` when SQL returned `null`.
 */
export function parseUtcDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/**
 * Extracts a lowercase 24-hex ObjectId string or `null` if invalid.
 */
function tryObjectIdHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const raw = (value as { toHexString: () => unknown }).toHexString();
    if (typeof raw === 'string' && OBJECT_ID_HEX.test(raw)) {
      return raw.toLowerCase();
    }
  }
  return null;
}

/**
 * Extracts a lowercase 24-hex ObjectId string or throws a CastError-style TypeError.
 */
export function toObjectIdHex(value: unknown): string {
  const hex = tryObjectIdHex(value);
  if (!hex) {
    throw new TypeError(
      `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value})`,
    );
  }
  return hex;
}

/**
 * Generates a fresh lowercase 24-hex ObjectId string using `Types.ObjectId`.
 */
export function newObjectIdHex(): string {
  return new Types.ObjectId().toHexString();
}

/**
 * Converts a stored lowercase 24-hex id into a `Types.ObjectId`.
 */
export function toObjectId(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex);
}

/**
 * Returns a transaction-bound executor when `tx` is non-null, or the pool executor.
 */
export function execFor(
  pool: Pool,
  tx: TransactionToken | null,
): PgQueryExecutor {
  return tx ? postgresExecutorOf(tx) : toPgExecutor(pool);
}

/**
 * Maps a PostgreSQL unique-key error into a non-DuplicateKeyError error carrying
 * store code `11000` for paths that explicitly inspect `error.code === 11000`.
 * Does not preserve SQLSTATE `'23505'` on `cause.originalCode` so transaction
 * wrappers do not convert it into `DuplicateKeyError`.
 */
export function duplicateKeyWithCode11000(error: unknown): Error {
  const message =
    error instanceof Error
      ? error.message
      : 'E11000 duplicate key error collection';
  return Object.assign(new Error(message), { code: 11000 });
}
