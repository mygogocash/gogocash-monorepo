import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import type { QuestMediaCleanupRow } from './quest-media-cleanup.port';
import type { QuestMediaQaCommandRow } from './quest-media-qa.port';
import { QUEST_BANNER_FIELDS } from './quest-media.validation';

export function escapeLikePattern(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

export function hexIdOf(value: unknown, field = 'id'): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected 24-hex ObjectId for ${field}`);
}

export function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export const CLEANUP_SELECT_COLUMNS = pgRaw(`
  id,
  quest_id,
  cleanup_key,
  payload_hash,
  replacement_revision,
  reason,
  asset,
  status,
  attempts,
  worker_token,
  lease_expires_at,
  last_error,
  deleted_at,
  delete_confirm_after,
  initial_delete_completed_at,
  created_at,
  updated_at,
  version,
  extra
`);

export interface QuestMediaCleanupPgRow extends Record<string, unknown> {
  id: string;
  quest_id: string;
  cleanup_key: string;
  payload_hash: string;
  replacement_revision: number;
  reason: string;
  asset: Record<string, unknown>;
  status: string;
  attempts: number;
  worker_token: string | null;
  lease_expires_at: Date | null;
  last_error: string | null;
  deleted_at: Date | null;
  delete_confirm_after: Date | null;
  initial_delete_completed_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
  version: number | null;
  extra: Record<string, unknown> | null;
}

function readNullKeys(extra: Record<string, unknown> | null): Set<string> {
  const raw = extra?.__null_keys;
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((v): v is string => typeof v === 'string'));
}

function applyExtraFields(
  target: Record<string, unknown>,
  extra: Record<string, unknown> | null,
): void {
  if (!extra) return;
  for (const [k, v] of Object.entries(extra)) {
    if (k === '__null_keys') continue;
    target[k] = v;
  }
}

export function rowToCleanup(
  row: QuestMediaCleanupPgRow,
): QuestMediaCleanupRow {
  const nullKeys = readNullKeys(row.extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    quest_id: new Types.ObjectId(row.quest_id),
    cleanup_key: row.cleanup_key,
    payload_hash: row.payload_hash,
    replacement_revision: row.replacement_revision,
    reason: row.reason,
    asset: row.asset,
    status: row.status,
    attempts: row.attempts,
  };
  if (row.worker_token !== null) out.worker_token = row.worker_token;
  else if (nullKeys.has('worker_token')) out.worker_token = null;

  if (row.lease_expires_at !== null)
    out.lease_expires_at = row.lease_expires_at;
  else if (nullKeys.has('lease_expires_at')) out.lease_expires_at = null;

  if (row.last_error !== null) out.last_error = row.last_error;
  else if (nullKeys.has('last_error')) out.last_error = null;

  if (row.deleted_at !== null) out.deleted_at = row.deleted_at;
  else if (nullKeys.has('deleted_at')) out.deleted_at = null;

  if (row.delete_confirm_after !== null) {
    out.delete_confirm_after = row.delete_confirm_after;
  } else if (nullKeys.has('delete_confirm_after')) {
    out.delete_confirm_after = null;
  }

  if (row.initial_delete_completed_at !== null) {
    out.initial_delete_completed_at = row.initial_delete_completed_at;
  } else if (nullKeys.has('initial_delete_completed_at')) {
    out.initial_delete_completed_at = null;
  }

  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  if (row.version !== null) out.__v = row.version;
  applyExtraFields(out, row.extra);
  return out as unknown as QuestMediaCleanupRow;
}

export const COMMAND_SELECT_COLUMNS = pgRaw(`
  id,
  request_key,
  payload_hash,
  quest_id,
  expected_revision,
  expected_config_revision,
  economic_change,
  task_v2_economic_change,
  status,
  attempt_token,
  lease_expires_at,
  attempts,
  planned_assets,
  superseded_assets,
  committed_revision,
  replacement_cleanup_completed_at,
  qa_marker,
  qa_cleanup_nonce_hash,
  qa_cleanup_objects_deleted_at,
  last_error,
  created_at,
  updated_at,
  version,
  extra
`);

export interface QuestMediaCommandPgRow extends Record<string, unknown> {
  id: string;
  request_key: string;
  payload_hash: string;
  quest_id: string;
  expected_revision: number;
  expected_config_revision: number | null;
  economic_change: boolean | null;
  task_v2_economic_change: boolean | null;
  status: string;
  attempt_token: string;
  lease_expires_at: Date | null;
  attempts: number;
  planned_assets: unknown[];
  superseded_assets: unknown[];
  committed_revision: number | null;
  replacement_cleanup_completed_at: Date | null;
  qa_marker: string | null;
  qa_cleanup_nonce_hash: string | null;
  qa_cleanup_objects_deleted_at: Date | null;
  last_error: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  version: number | null;
  extra: Record<string, unknown> | null;
}

export function rowToCommand(
  row: QuestMediaCommandPgRow,
): QuestMediaQaCommandRow {
  const nullKeys = readNullKeys(row.extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    request_key: row.request_key,
    payload_hash: row.payload_hash,
    quest_id: new Types.ObjectId(row.quest_id),
    expected_revision: row.expected_revision,
    status: row.status,
    attempt_token: row.attempt_token,
    attempts: row.attempts,
    planned_assets: row.planned_assets,
    superseded_assets: row.superseded_assets,
  };
  if (row.expected_config_revision !== null) {
    out.expected_config_revision = row.expected_config_revision;
  }
  if (row.economic_change !== null) out.economic_change = row.economic_change;
  if (row.task_v2_economic_change !== null) {
    out.task_v2_economic_change = row.task_v2_economic_change;
  }
  if (row.lease_expires_at !== null)
    out.lease_expires_at = row.lease_expires_at;
  else if (nullKeys.has('lease_expires_at')) out.lease_expires_at = null;

  if (row.committed_revision !== null) {
    out.committed_revision = row.committed_revision;
  }
  if (row.replacement_cleanup_completed_at !== null) {
    out.replacement_cleanup_completed_at = row.replacement_cleanup_completed_at;
  }
  if (row.qa_marker !== null) out.qa_marker = row.qa_marker;
  if (row.qa_cleanup_nonce_hash !== null) {
    out.qa_cleanup_nonce_hash = row.qa_cleanup_nonce_hash;
  }
  if (row.qa_cleanup_objects_deleted_at !== null) {
    out.qa_cleanup_objects_deleted_at = row.qa_cleanup_objects_deleted_at;
  }
  if (row.last_error !== null) out.last_error = row.last_error;
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  if (row.version !== null) out.__v = row.version;
  applyExtraFields(out, row.extra);
  return out as unknown as QuestMediaQaCommandRow;
}

export function questBannerFieldsReferenceClause(url: string): PgSqlFragment {
  const parts: PgSqlFragment[] = [];
  for (const { key } of QUEST_BANNER_FIELDS) {
    parts.push(pgSql`${pgRaw(`"${key}"`)} = ${url}`);
    parts.push(pgSql`banner_assets -> ${key} ->> 'url' = ${url}`);
  }
  const joined = parts.reduce(
    (acc, part, idx) => (idx === 0 ? part : pgSql`${acc} OR ${part}`),
    pgSql`FALSE`,
  );
  return pgSql`(${joined})`;
}

export function stripNullKeysExpr(keys: readonly string[]): PgSqlFragment {
  return pgSql`
    CASE
      WHEN extra IS NULL OR NOT (extra ? '__null_keys') THEN extra
      ELSE jsonb_set(
        extra,
        '{__null_keys}',
        COALESCE(
          (
            SELECT jsonb_agg(v)
            FROM jsonb_array_elements_text(extra -> '__null_keys') AS v
            WHERE v <> ALL(${[...keys]}::text[])
          ),
          '[]'::jsonb
        )
      )
    END
  `;
}
