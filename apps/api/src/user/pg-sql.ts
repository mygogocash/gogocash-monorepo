import {
  pgJoin,
  pgRaw as raw,
  pgSql,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { Types } from 'mongoose';

import {
  isPostgresUniqueViolation,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';

/** Valid PostgreSQL schema identifier: lowercase letters, digits, underscores. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** Postgres raw client surface used by the user-module Postgres adapters. */
export type UserPgPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

const empty = raw('');

function join(
  values: readonly unknown[],
  separator = ', ',
): ReturnType<typeof pgJoin> {
  return pgJoin(
    values.map((v) =>
      typeof v === 'object' && v !== null && 'compile' in v
        ? (v as PgSqlFragment)
        : pgSql`${v}`,
    ),
    separator,
  );
}

export { empty, isPostgresUniqueViolation, join, pgSql, raw };

/**
 * Qualifies a table name with an optional validated schema identifier.
 * Throws if `schema` is not lowercase alphanumeric + underscores.
 */
export function pgTable(tableName: string, schema?: string): PgRawSql {
  if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
  return raw(schema ? `"${schema}".${tableName}` : tableName);
}

/**
 * Formats a `timestamptz` column read expression as `AT TIME ZONE 'UTC'` so
 * `@prisma/adapter-pg` returns the true UTC instant regardless of session `TimeZone`.
 */
export function utcCol(column: string, alias: string = column): string {
  return `${column} AT TIME ZONE 'UTC' AS ${alias}`;
}

/**
 * Converts a `Types.ObjectId` or 24-char hex string into lowercase 24-char hex,
 * or returns `null` when the value is not a valid ObjectId.
 */
export function toObjectIdHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return /^[0-9a-f]{24}$/.test(trimmed) ? trimmed : null;
  }
  return null;
}
