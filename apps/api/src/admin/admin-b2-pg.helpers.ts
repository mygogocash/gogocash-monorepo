import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
  pgRaw,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

const HEX_24 = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** Generates a new 24-hex ObjectId string. */
export function newObjectIdHex(): string {
  return new Types.ObjectId().toHexString();
}

/**
 * Validates and lowercases a 24-hex ObjectId string (or ObjectId instance),
 * throwing a `CastError`-named Error when invalid so store cast contracts match.
 */
export function requireObjectIdHex(value: unknown, label: string): string {
  if (value instanceof Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }
  if (typeof value === 'string' && HEX_24.test(value)) {
    return value.toLowerCase();
  }
  const err = new Error(
    `Cast to ObjectId failed for ${label}: ${String(value)}`,
  );
  err.name = 'CastError';
  throw err;
}

/** Formats a `timestamptz` column in UTC ISO-8601 text to avoid local-TZ drift. */
export function utcCol(col: string, alias: string = col): PgRawSql {
  const cleanAlias = alias.includes('.') ? alias.split('.').pop()! : alias;
  return pgRaw(
    `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${cleanAlias}`,
  );
}

/** Parses a UTC ISO-8601 string selected via `utcCol` (or returns `undefined`). */
export function fromUtcIso(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp: ${String(value)}`);
  }
  return parsed;
}

/** Formats a `Date` to ISO-8601 UTC text for `$1::timestamptz` binding. */
export function toIsoParam(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Escapes `%`, `_`, and `\` for `ILIKE ... ESCAPE '\'`. */
export function escapeLikeLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function isDirectToken(tx: TransactionToken): boolean {
  try {
    pgDirectExecutorOf(tx);
    return true;
  } catch (error) {
    if (error instanceof DuplicateKeyError) throw error;
    if (
      error instanceof Error &&
      error.message === 'the Postgres transaction has ended'
    ) {
      throw error;
    }
    return false;
  }
}

/** Resolves a transaction-bound executor for both DirectPg and PostgresTransaction tokens. */
export function resolvePgExecutor(
  connection: PgConnection,
  tx?: TransactionToken | null,
): PgQueryExecutor {
  if (!tx) return toPgExecutor(connection);
  return isDirectToken(tx) ? pgDirectExecutorOf(tx) : postgresExecutorOf(tx);
}

/** Converts PostgreSQL unique violations (`23505`) to `DuplicateKeyError`, poisoning active tx tokens. */
export function rethrowPgDuplicate(
  tx: TransactionToken | null | undefined,
  error: unknown,
): never {
  if (isPgUniqueViolation(error)) {
    if (!tx) throw new DuplicateKeyError(undefined, { cause: error });
    throw isDirectToken(tx)
      ? pgDirectDuplicateIn(tx, error)
      : postgresDuplicateIn(tx, error);
  }
  throw error;
}
