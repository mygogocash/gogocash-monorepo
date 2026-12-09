import { randomBytes } from 'node:crypto';

import type { SupportChannel, SupportThreadStatus } from '@gogocash/contracts';

import {
  pgRaw,
  pgSql,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from '../data-access/postgres/pg-sql';

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;
const UNIQUE_VIOLATION_SQLSTATE = '23505';

export function supportExecutor(connection: PgConnection): PgQueryExecutor {
  return toPgExecutor(connection);
}

/**
 * Validates and lowercases a 24-character hex identifier before any query runs.
 */
export function parseObjectIdHex(value: string, label: string): string {
  if (typeof value !== 'string' || !OBJECT_ID_HEX_REGEX.test(value)) {
    throw new Error(`${label} must be a 24-character hex id.`);
  }
  return value.toLowerCase();
}

export function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

export function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION_SQLSTATE
  );
}

export function toUtcDate(value: unknown, label: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`${label} must be a valid date.`);
    }
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  throw new Error(`${label} must be a valid date.`);
}

export function toNullableUtcDate(value: unknown, label: string): Date | null {
  if (value === null || value === undefined) return null;
  return toUtcDate(value, label);
}

/**
 * Resolves a nullable field that tracks stored-null vs omitted (`*_is_null`
 * boolean marker, where `TRUE` means stored null and `NULL` with a `NULL`
 * value means the field was never stored).
 */
export function readMarkedNullable<T>(
  value: T | null | undefined,
  isNull: boolean | null | undefined,
): T | null | undefined {
  if (value !== null && value !== undefined) return value;
  if (isNull === true) return null;
  return undefined;
}

/**
 * Resolves a stored timestamp or legacy ISO text column pair.
 */
export function readTimestampOrText(
  ts: Date | string | null | undefined,
  text: string | null | undefined,
): Date | null {
  if (ts !== null && ts !== undefined) {
    return toUtcDate(ts, 'timestamp');
  }
  if (typeof text === 'string') {
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export const SUPPORT_THREADS_TABLE = pgRaw('support_threads');
export const SUPPORT_MESSAGES_TABLE = pgRaw('support_messages');
export const USERS_TABLE = pgRaw('users');

export type SupportChatContextRow = {
  context_type: string | null;
  context_ref_id: string | null;
  context_is_null: boolean | null;
  snapshot_shop_name: string | null;
  snapshot_shop_name_is_null: boolean | null;
  snapshot_source_status: string | null;
  snapshot_source_status_is_null: boolean | null;
  snapshot_amount_minor: string | number | null;
  snapshot_amount_minor_is_null: boolean | null;
  snapshot_currency: string | null;
  snapshot_currency_is_null: boolean | null;
  snapshot_occurred_at: Date | string | null;
  snapshot_occurred_at_is_null: boolean | null;
  snapshot_is_null: boolean | null;
};

/**
 * Rebuilds a message `context` object matching MongoDB/Mongoose shapes
 * (`undefined` when omitted, `null` when explicitly null, nested `snapshot`
 * omitted or `null` or populated).
 */
export function readMessageContext(row: SupportChatContextRow):
  | {
      type: string;
      ref_id: string;
      snapshot?: Record<string, unknown> | null;
    }
  | null
  | undefined {
  if (row.context_type === null && row.context_ref_id === null) {
    return row.context_is_null === true ? null : undefined;
  }
  if (row.context_type === null || row.context_ref_id === null) {
    return undefined;
  }

  let snapshot: Record<string, unknown> | null | undefined;

  if (row.snapshot_is_null === true) {
    snapshot = null;
  } else {
    const built: Record<string, unknown> = {};
    if (
      row.snapshot_shop_name !== null ||
      row.snapshot_shop_name_is_null === true
    ) {
      built.shop_name = row.snapshot_shop_name ?? null;
    }
    if (
      row.snapshot_source_status !== null ||
      row.snapshot_source_status_is_null === true
    ) {
      built.source_status = row.snapshot_source_status ?? null;
    }
    if (
      row.snapshot_amount_minor !== null ||
      row.snapshot_amount_minor_is_null === true
    ) {
      built.amount_minor =
        row.snapshot_amount_minor === null
          ? null
          : Number(row.snapshot_amount_minor);
    }
    if (
      row.snapshot_currency !== null ||
      row.snapshot_currency_is_null === true
    ) {
      built.currency = row.snapshot_currency ?? null;
    }
    if (
      row.snapshot_occurred_at !== null ||
      row.snapshot_occurred_at_is_null === true
    ) {
      built.occurred_at = toNullableUtcDate(
        row.snapshot_occurred_at,
        'snapshot_occurred_at',
      );
    }

    if (Object.keys(built).length > 0) {
      snapshot = built;
    }
  }

  return {
    type: row.context_type,
    ref_id: row.context_ref_id,
    ...(snapshot !== undefined ? { snapshot } : {}),
  };
}

/**
 * Rebuilds `system_vars` from `jsonb` paired with `jsonb_typeof(system_vars)`
 * (`undefined` for SQL NULL, `null` for JSON null, shallow copy for object).
 */
export function readSystemVars(
  value: unknown,
  valueType?: string | null,
): Record<string, unknown> | null | undefined {
  if (valueType !== undefined) {
    if (valueType === null) return undefined;
    if (valueType === 'null') return null;
    if (
      valueType === 'object' &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      return { ...(value as Record<string, unknown>) };
    }
    return undefined;
  }
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return undefined;
}

/**
 * Normalizes a non-optional channel with the Mongoose fallback when legacy
 * data is read as a hydrated document (`SupportInboxStorePort`).
 */
export function readThreadChannel(channel: string | null): SupportChannel {
  return (channel ?? undefined) as SupportChannel;
}

export function readThreadStatus(status: string | null): SupportThreadStatus {
  return (status ?? 'open') as SupportThreadStatus;
}

/**
 * SQL fragment matching messages visible to a member / delivered to staff
 * (`delivery_state IS NULL OR delivery_state NOT IN ('pending', 'failed')`).
 */
export const PG_DELIVERED_MESSAGE_CONDITION: PgSqlFragment = pgSql`(delivery_state IS NULL OR delivery_state NOT IN ('pending', 'failed'))`;
