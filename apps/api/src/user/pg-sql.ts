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

import { storedObjectId } from './merged-account';
import type { InviterRow } from './referral-chain';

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

/** The `users` columns one hop of the inviter-chain walk reads. */
export const PG_INVITER_LINK_COLUMNS = raw(
  'id, referred_by, merged_into_user_id, merged_into_user_id_raw, stored_null_keys',
);

/** A `users` row read with {@link PG_INVITER_LINK_COLUMNS}. */
export type PgInviterLinkRow = {
  id: string;
  referred_by: string | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
};

/**
 * The merge pointer as MongoDB stored it: a value the import kept raw (a
 * name, a blank, a number), an explicit null, the account id, or nothing.
 * `readMergedPointer` refuses the raw forms, so a broken link fails closed
 * instead of reading as "not merged" (#5165 L4).
 */
export function pgStoredMergePointer(
  row: Omit<PgInviterLinkRow, 'id' | 'referred_by'>,
): { merged_into_user_id?: unknown } {
  const keptRaw = row.merged_into_user_id_raw;
  if (keptRaw !== null && keptRaw !== undefined) {
    return { merged_into_user_id: keptRaw };
  }
  if (
    Array.isArray(row.stored_null_keys) &&
    row.stored_null_keys.includes('merged_into_user_id')
  ) {
    return { merged_into_user_id: null };
  }
  const pointer = row.merged_into_user_id;
  if (pointer === null) return {};
  // An id reads back as the ObjectId MongoDB holds; anything else stays as
  // it is, so the walk refuses it.
  return { merged_into_user_id: storedObjectId(pointer) ?? pointer };
}

/**
 * The row the inviter-chain walk's MongoDB read returns (`InviterRow`),
 * from a row read with {@link PG_INVITER_LINK_COLUMNS}. Without the merge
 * pointer a loop through a merged account reads as clear (#4336 L3).
 */
export function pgInviterLink(row: PgInviterLinkRow): InviterRow {
  return {
    _id: new Types.ObjectId(row.id),
    ...(row.referred_by === null ? {} : { referred_by: row.referred_by }),
    ...pgStoredMergePointer(row),
  };
}
