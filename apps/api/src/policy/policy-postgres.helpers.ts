import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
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
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  CATEGORY_ICON_KEYS,
  CATEGORY_LIFECYCLE_STATES,
} from 'src/offer/schemas/category.schema';

export type Row = Record<string, unknown>;

const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const HEX_24 = /^[0-9a-f]{24}$/i;
const ICON_KEY_SET = new Set<string>(CATEGORY_ICON_KEYS);
const LIFECYCLE_STATE_SET = new Set<string>(CATEGORY_LIFECYCLE_STATES);

/** Validated `Categories`, `Policies`, etc. identifier, optionally schema-qualified. */
export function policyTable(table: string, schema?: string): PgRawSql {
  return pgTable(table, schema);
}

/**
 * Normalizes a caller-supplied 24-hex string or ObjectId into lowercase 24-hex
 * text, throwing the driver's `BSONError` if invalid before any SQL runs.
 */
export function toIdHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && HEX_24.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId(value as string).toHexString();
}

export function newIdHex(): string {
  return new Types.ObjectId().toHexString();
}

export function toIsoUtc(value: Date): string {
  return value.toISOString();
}

export function fromUtcIso(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  return new Date(String(value));
}

export function utcCol(column: string, alias = column): PgSqlFragment {
  return pgSql`to_char(${pgRaw(column)} AT TIME ZONE 'UTC', ${pgRaw(`'${UTC_FMT}'`)}) AS ${pgRaw(alias)}`;
}

export function execOf(
  pool: PgConnection,
  tx?: TransactionToken | null,
): PgQueryExecutor {
  return tx ? postgresExecutorOf(tx) : toPgExecutor(pool);
}

export async function inspectPostgresTransactionCapability(
  pool: PgConnection,
): Promise<{
  supported: boolean;
  topology: 'replica-set' | 'unavailable';
  reason?: string;
}> {
  try {
    await execOf(pool).queryOne(pgSql`SELECT 1 AS ok`);
    return { supported: true, topology: 'replica-set' };
  } catch (error) {
    const detail = error instanceof Error ? error.name : 'unknown';
    return {
      supported: false,
      topology: 'unavailable',
      reason: `PostgreSQL transaction capability check failed (${detail})`,
    };
  }
}

export function rethrowTxOrRaw(
  tx: TransactionToken | null | undefined,
  error: unknown,
): never {
  if (tx && isPgUniqueViolation(error)) {
    let isDirectToken = false;
    try {
      pgDirectExecutorOf(tx);
      isDirectToken = true;
    } catch (tokenCheckError) {
      if (tokenCheckError instanceof DuplicateKeyError) {
        throw tokenCheckError;
      }
    }
    throw isDirectToken
      ? pgDirectDuplicateIn(tx, error)
      : postgresDuplicateIn(tx, error);
  }
  throw error;
}

export function jsonParam(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function reviveNestedDates(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveNestedDates);
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
      return new Date(value);
    }
    return value;
  }
  const out: Row = {};
  for (const [k, v] of Object.entries(value as Row)) {
    out[k] = reviveNestedDates(v);
  }
  return out;
}

export function decodeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  return reviveNestedDates(value);
}

export function decodePolicyRow(row: Row): Row {
  const out: Row = {
    _id: String(row.id),
    category_id: String(row.category_id),
  };
  if (row.banner !== null && row.banner !== undefined) {
    out.banner = decodeJsonValue(row.banner);
  }
  if (row.terms !== null && row.terms !== undefined) {
    out.terms = decodeJsonValue(row.terms);
  }
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

export const POLICY_SELECT = pgSql`id, category_id, banner, terms, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

export function encodeIconKey(value: unknown): {
  icon_key: string | null;
  icon_key_kind: string | null;
} {
  if (value === undefined || value === null) {
    return { icon_key: null, icon_key_kind: null };
  }
  const text = String(value);
  return {
    icon_key: text,
    icon_key_kind: ICON_KEY_SET.has(text) ? 'enum' : 'raw',
  };
}

export function encodeLifecycleStatus(value: unknown): {
  lifecycle_status: string | null;
  lifecycle_status_kind: string | null;
} {
  if (value === undefined) {
    return { lifecycle_status: null, lifecycle_status_kind: null };
  }
  if (value === null) {
    return { lifecycle_status: null, lifecycle_status_kind: 'null' };
  }
  const text = String(value);
  return {
    lifecycle_status: text,
    lifecycle_status_kind: LIFECYCLE_STATE_SET.has(text) ? 'enum' : 'raw',
  };
}

export function encodeNameNormalized(value: unknown): {
  name_normalized: string | null;
  name_normalized_kind: string | null;
} {
  if (value === undefined) {
    return { name_normalized: null, name_normalized_kind: null };
  }
  if (value === null) {
    return { name_normalized: null, name_normalized_kind: 'null' };
  }
  return {
    name_normalized: String(value),
    name_normalized_kind: 'string',
  };
}

export function encodeRevision(value: unknown): {
  revision: number | null;
  revision_text: string | null;
  revision_kind: string | null;
} {
  if (value === undefined || value === null) {
    return { revision: null, revision_text: null, revision_kind: null };
  }
  if (typeof value === 'string') {
    return { revision: null, revision_text: value, revision_kind: 'string' };
  }
  const num = Number(value);
  return {
    revision: num,
    revision_text: null,
    revision_kind: num >= 1 ? 'number' : 'raw',
  };
}

export function encodeRetiredAt(value: unknown): {
  retired_at: string | null;
  retired_at_kind: string | null;
} {
  if (value === undefined) {
    return { retired_at: null, retired_at_kind: null };
  }
  if (value === null) {
    return { retired_at: null, retired_at_kind: 'null' };
  }
  return {
    retired_at: toIsoUtc(
      value instanceof Date ? value : new Date(String(value)),
    ),
    retired_at_kind: 'date',
  };
}

export function encodePurgeAfter(value: unknown): {
  purge_after: string | null;
  purge_after_text: string | null;
  purge_after_kind: string | null;
} {
  if (value === undefined) {
    return {
      purge_after: null,
      purge_after_text: null,
      purge_after_kind: null,
    };
  }
  if (value === null) {
    return {
      purge_after: null,
      purge_after_text: null,
      purge_after_kind: 'null',
    };
  }
  if (typeof value === 'string') {
    return {
      purge_after: null,
      purge_after_text: value,
      purge_after_kind: 'text',
    };
  }
  return {
    purge_after: toIsoUtc(
      value instanceof Date ? value : new Date(String(value)),
    ),
    purge_after_text: null,
    purge_after_kind: 'date',
  };
}

export const CATEGORY_SELECT = pgSql`id, name, name_normalized, name_normalized_kind, icon_key, icon_key_kind, lifecycle_status, lifecycle_status_kind, revision, revision_text, revision_kind, ${utcCol('retired_at')}, retired_at_kind, ${utcCol('purge_after')}, purge_after_text, purge_after_kind, image, banner, image_asset, banner_asset, sort_order, sort_order_kind, extra, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

export function decodeCategoryRow(row: Row): Row {
  const out: Row = { _id: String(row.id) };
  if (row.name !== null && row.name !== undefined) {
    out.name = String(row.name);
  }
  if (row.name_normalized_kind === 'string') {
    out.name_normalized = row.name_normalized;
  } else if (row.name_normalized_kind === 'null') {
    out.name_normalized = null;
  }
  if (row.icon_key_kind !== null && row.icon_key_kind !== undefined) {
    out.icon_key = row.icon_key;
  }
  if (row.lifecycle_status_kind === 'null') {
    out.lifecycle_status = null;
  } else if (
    row.lifecycle_status_kind === 'enum' ||
    row.lifecycle_status_kind === 'raw'
  ) {
    out.lifecycle_status = row.lifecycle_status;
  }
  if (row.revision_kind === 'number' || row.revision_kind === 'raw') {
    out.revision = Number(row.revision);
  } else if (row.revision_kind === 'string') {
    out.revision = row.revision_text;
  }
  if (row.retired_at_kind === 'date') {
    out.retired_at = fromUtcIso(row.retired_at);
  } else if (row.retired_at_kind === 'null') {
    out.retired_at = null;
  }
  if (row.purge_after_kind === 'date') {
    out.purge_after = fromUtcIso(row.purge_after);
  } else if (row.purge_after_kind === 'text') {
    out.purge_after = row.purge_after_text;
  } else if (row.purge_after_kind === 'null') {
    out.purge_after = null;
  }
  if (row.image !== null && row.image !== undefined) out.image = row.image;
  if (row.banner !== null && row.banner !== undefined) out.banner = row.banner;
  if (row.image_asset !== null && row.image_asset !== undefined) {
    out.image_asset = decodeJsonValue(row.image_asset);
  }
  if (row.banner_asset !== null && row.banner_asset !== undefined) {
    out.banner_asset = decodeJsonValue(row.banner_asset);
  }
  if (row.sort_order_kind === 'number') {
    out.sort_order = Number(row.sort_order);
  } else if (row.sort_order_kind === 'null') {
    out.sort_order = null;
  }
  if (row.extra !== null && row.extra !== undefined) {
    Object.assign(out, decodeJsonValue(row.extra) as Row);
  }
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

export const SOURCE_SELECT = pgSql`id, category_id, source, source_key, request_key, active, tombstoned, revision, ${utcCol('retired_at')}, ${utcCol('purged_at')}, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

export function decodeSourceRow(row: Row): Row {
  const out: Row = {
    _id: String(row.id),
    category_id: String(row.category_id),
    source: row.source,
    source_key: row.source_key,
    request_key: row.request_key,
    active: row.active,
    tombstoned: row.tombstoned,
    revision: Number(row.revision),
  };
  const retiredAt = fromUtcIso(row.retired_at);
  if (retiredAt !== undefined) out.retired_at = retiredAt;
  const purgedAt = fromUtcIso(row.purged_at);
  if (purgedAt !== undefined) out.purged_at = purgedAt;
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

export const LIFECYCLE_COMMAND_SELECT = pgSql`id, request_key, payload_hash, category_id, operation, status, attempt_token, compensation_token, ${utcCol('compensation_claimed_at')}, ${utcCol('lease_expires_at')}, attempts, upload_state, planned_asset, response, last_error, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

export function decodeLifecycleCommandRow(row: Row): Row {
  const out: Row = {
    _id: String(row.id),
    request_key: row.request_key,
    payload_hash: row.payload_hash,
    category_id: String(row.category_id),
    status: row.status,
    attempt_token: row.attempt_token,
    attempts: Number(row.attempts),
  };
  if (row.operation !== null && row.operation !== undefined) {
    out.operation = row.operation;
  }
  if (row.compensation_token !== null && row.compensation_token !== undefined) {
    out.compensation_token = row.compensation_token;
  }
  const claimedAt = fromUtcIso(row.compensation_claimed_at);
  if (claimedAt !== undefined) out.compensation_claimed_at = claimedAt;
  const leaseAt = fromUtcIso(row.lease_expires_at);
  if (leaseAt !== undefined) out.lease_expires_at = leaseAt;
  if (row.upload_state !== null && row.upload_state !== undefined) {
    out.upload_state = row.upload_state;
  }
  if (row.planned_asset !== null && row.planned_asset !== undefined) {
    out.planned_asset = decodeJsonValue(row.planned_asset);
  }
  if (row.response !== null && row.response !== undefined) {
    out.response = decodeJsonValue(row.response);
  }
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = row.last_error;
  }
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

export const WRITE_COMMAND_SELECT = pgSql`id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, compensation_token, ${utcCol('lease_expires_at')}, attempts, planned_assets, response, last_error`;

export function decodeWriteCommandRow(row: Row): Row {
  const out: Row = {
    _id: String(row.id),
    request_key: String(row.request_key),
    payload_hash: String(row.payload_hash),
    owner_type: row.owner_type,
    owner_id: String(row.owner_id),
    operation: row.operation,
    status: row.status,
    attempt_token: String(row.attempt_token),
    attempts: Number(row.attempts),
  };
  if (row.compensation_token !== null && row.compensation_token !== undefined) {
    out.compensation_token = String(row.compensation_token);
  }
  const leaseAt = fromUtcIso(row.lease_expires_at);
  if (leaseAt !== undefined) out.lease_expires_at = leaseAt;
  if (row.planned_assets !== null && row.planned_assets !== undefined) {
    out.planned_assets = decodeJsonValue(row.planned_assets);
  }
  if (row.response !== null && row.response !== undefined) {
    out.response = decodeJsonValue(row.response);
  }
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = String(row.last_error);
  }
  return out;
}
