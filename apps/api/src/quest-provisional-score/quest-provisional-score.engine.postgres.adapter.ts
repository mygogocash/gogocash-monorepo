import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  pgJoin,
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
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import {
  decodeQuestRow,
  parsePgDate,
  pgQuestSelectColumns,
  pgUtcBind,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
  tryObjectIdHex,
  type PgQuestRow,
} from './quest-provisional-score.postgres.helpers';

type ColumnKind =
  | 'objectid'
  | 'point_user_id'
  | 'text'
  | 'int'
  | 'bigint'
  | 'bigint_array'
  | 'decimal'
  | 'bool'
  | 'date';

interface ColumnSpec {
  readonly column: string;
  readonly kind: ColumnKind;
  readonly storedMarker?: string;
}

const QUEST_FILTER_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  reward_model: { column: 'reward_model', kind: 'text' },
  status: { column: 'status', kind: 'text' },
  'provisional_scoring.policy': {
    column: 'provisional_scoring_policy',
    kind: 'text',
  },
  'provisional_scoring.state': {
    column: 'provisional_scoring_state',
    kind: 'text',
  },
  'provisional_scoring.projection_version': {
    column: 'provisional_scoring_projection_version',
    kind: 'int',
  },
  'provisional_scoring.window_start_at': {
    column: 'provisional_scoring_window_start_at',
    kind: 'date',
  },
  'provisional_scoring.window_end_exclusive_at': {
    column: 'provisional_scoring_window_end_exclusive_at',
    kind: 'date',
    storedMarker: 'provisional_scoring_window_end_exclusive_at_is_null',
  },
  'provisional_scoring.arrival_grace_end_at': {
    column: 'provisional_scoring_arrival_grace_end_at',
    kind: 'date',
  },
  'provisional_scoring.frozen_at': {
    column: 'provisional_scoring_frozen_at',
    kind: 'date',
  },
  'provisional_scoring.economics_epoch': {
    column: 'provisional_scoring_economics_epoch',
    kind: 'int',
  },
};

const OFFER_FILTER_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  offer_id: { column: 'offer_id', kind: 'bigint' },
  merchant_id: { column: 'merchant_id', kind: 'bigint' },
  extra_point: { column: 'extra_point', kind: 'decimal' },
  disabled: { column: 'disabled', kind: 'bool' },
  status: { column: 'status', kind: 'text' },
  source: { column: 'source', kind: 'text' },
};

const POINT_FILTER_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  user_id: { column: 'user_id', kind: 'point_user_id' },
  conversion_id: { column: 'conversion_id', kind: 'decimal' },
  type: { column: 'type', kind: 'text' },
  action: { column: 'action', kind: 'text' },
  idempotency_key: { column: 'idempotency_key', kind: 'text' },
  point: { column: 'point', kind: 'decimal' },
  createdAt: { column: 'created_at', kind: 'date' },
  created_at: { column: 'created_at', kind: 'date' },
  updatedAt: { column: 'updated_at', kind: 'date' },
  updated_at: { column: 'updated_at', kind: 'date' },
};

const EVENT_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  event_key: { column: 'event_key', kind: 'text' },
  quest_id: { column: 'quest_id', kind: 'objectid' },
  conversion_id: { column: 'conversion_id', kind: 'objectid' },
  canonical_provider_identity: {
    column: 'canonical_provider_identity',
    kind: 'text',
  },
  user_id: { column: 'user_id', kind: 'objectid' },
  status: { column: 'status', kind: 'text' },
  classification: { column: 'classification', kind: 'text' },
  reason: { column: 'reason', kind: 'text' },
  frozen_score: { column: 'frozen_score', kind: 'decimal' },
  delta: { column: 'delta', kind: 'decimal' },
  epoch: { column: 'epoch', kind: 'int' },
  fx_currency: { column: 'fx_currency', kind: 'text' },
  fx_rate_to_thb: { column: 'fx_rate_to_thb', kind: 'decimal' },
  fx_source: { column: 'fx_source', kind: 'text' },
  fx_as_of: { column: 'fx_as_of', kind: 'date' },
  source_payload_hash: { column: 'source_payload_hash', kind: 'text' },
  score_input_hash: { column: 'score_input_hash', kind: 'text' },
  score_conversion_at: { column: 'score_conversion_at', kind: 'date' },
  observed_at: { column: 'observed_at', kind: 'date' },
  projection_version: { column: 'projection_version', kind: 'int' },
  event_kind: { column: 'event_kind', kind: 'text' },
  replay_generation: { column: 'replay_generation', kind: 'int' },
  createdAt: { column: 'created_at', kind: 'date' },
  created_at: { column: 'created_at', kind: 'date' },
  updatedAt: { column: 'updated_at', kind: 'date' },
  updated_at: { column: 'updated_at', kind: 'date' },
};

const STATE_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  quest_id: { column: 'quest_id', kind: 'objectid' },
  conversion_id: { column: 'conversion_id', kind: 'objectid' },
  canonical_provider_identity: {
    column: 'canonical_provider_identity',
    kind: 'text',
  },
  user_id: { column: 'user_id', kind: 'objectid' },
  projection_version: { column: 'projection_version', kind: 'int' },
  status: { column: 'status', kind: 'text' },
  classification: { column: 'classification', kind: 'text' },
  reason: { column: 'reason', kind: 'text' },
  score_active: { column: 'score_active', kind: 'bool' },
  frozen_score: { column: 'frozen_score', kind: 'decimal' },
  fx_currency: { column: 'fx_currency', kind: 'text' },
  fx_rate_to_thb: { column: 'fx_rate_to_thb', kind: 'decimal' },
  fx_source: { column: 'fx_source', kind: 'text' },
  fx_as_of: { column: 'fx_as_of', kind: 'date' },
  epoch: { column: 'epoch', kind: 'int' },
  merchant_id: { column: 'merchant_id', kind: 'bigint' },
  source_payload_hash: { column: 'source_payload_hash', kind: 'text' },
  score_input_hash: { column: 'score_input_hash', kind: 'text' },
  score_conversion_at: { column: 'score_conversion_at', kind: 'date' },
  last_observed_at: { column: 'last_observed_at', kind: 'date' },
  source_transition_version: {
    column: 'source_transition_version',
    kind: 'int',
  },
  createdAt: { column: 'created_at', kind: 'date' },
  created_at: { column: 'created_at', kind: 'date' },
  updatedAt: { column: 'updated_at', kind: 'date' },
  updated_at: { column: 'updated_at', kind: 'date' },
};

const PROJECTION_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  quest_id: { column: 'quest_id', kind: 'objectid' },
  user_id: { column: 'user_id', kind: 'objectid' },
  projection_version: { column: 'projection_version', kind: 'int' },
  conversion_points: { column: 'conversion_points', kind: 'decimal' },
  merchant_bonus_points: { column: 'merchant_bonus_points', kind: 'decimal' },
  threshold_bonus_points: { column: 'threshold_bonus_points', kind: 'decimal' },
  referral_points: { column: 'referral_points', kind: 'decimal' },
  social_points: { column: 'social_points', kind: 'decimal' },
  score: { column: 'score', kind: 'decimal' },
  active_merchant_ids: { column: 'active_merchant_ids', kind: 'bigint_array' },
  source_high_water: { column: 'source_high_water', kind: 'text' },
  point_source_high_water: { column: 'point_source_high_water', kind: 'text' },
  projected_at: { column: 'projected_at', kind: 'date' },
  createdAt: { column: 'created_at', kind: 'date' },
  created_at: { column: 'created_at', kind: 'date' },
  updatedAt: { column: 'updated_at', kind: 'date' },
  updated_at: { column: 'updated_at', kind: 'date' },
};

const LEASE_COLUMNS: Record<string, ColumnSpec> = {
  _id: { column: 'id', kind: 'objectid' },
  id: { column: 'id', kind: 'objectid' },
  lease_key: { column: 'lease_key', kind: 'text' },
  owner_token: { column: 'owner_token', kind: 'text' },
  expires_at: {
    column: 'expires_at',
    kind: 'date',
    storedMarker: 'expires_at_stored',
  },
  last_completed_at: {
    column: 'last_completed_at',
    kind: 'date',
    storedMarker: 'last_completed_at_stored',
  },
  point_scan_completed_at: { column: 'point_scan_completed_at', kind: 'date' },
  last_completed_id: { column: 'last_completed_id', kind: 'objectid' },
  reconciliation_cursor_id: {
    column: 'reconciliation_cursor_id',
    kind: 'objectid',
  },
  reconciliation_high_water_id: {
    column: 'reconciliation_high_water_id',
    kind: 'objectid',
  },
  last_reconciliation_at: { column: 'last_reconciliation_at', kind: 'date' },
  backoff_until: { column: 'backoff_until', kind: 'date' },
  backoff_attempts: { column: 'backoff_attempts', kind: 'int' },
  last_error_code: { column: 'last_error_code', kind: 'text' },
  fenced_writes: { column: 'fenced_writes', kind: 'int' },
  createdAt: { column: 'created_at', kind: 'date' },
  created_at: { column: 'created_at', kind: 'date' },
  updatedAt: { column: 'updated_at', kind: 'date' },
  updated_at: { column: 'updated_at', kind: 'date' },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  if (value instanceof Date || value instanceof RegExp) return false;
  if (value instanceof Types.ObjectId || Array.isArray(value)) return false;
  return Object.getPrototypeOf(value) === Object.prototype;
}

function coerceScalar(value: unknown, kind: ColumnKind): unknown {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case 'objectid':
      return tryObjectIdHex(value) ?? String(value);
    case 'point_user_id':
      return tryObjectIdHex(value) ?? String(value);
    case 'text':
      return String(value);
    case 'int':
    case 'bigint':
    case 'decimal':
      return Number(value);
    case 'bigint_array':
      return Array.isArray(value) ? value.map((item) => Number(item)) : [];
    case 'bool':
      return Boolean(value);
    case 'date':
      return value instanceof Date ? value : new Date(String(value));
  }
}

function bindTypedValue(value: unknown, kind: ColumnKind): PgSqlFragment {
  if (value === null || value === undefined) {
    return pgSql`NULL`;
  }
  switch (kind) {
    case 'objectid': {
      const hex = tryObjectIdHex(value);
      return pgSql`${hex ?? String(value)}::text`;
    }
    case 'point_user_id': {
      const hex = tryObjectIdHex(value);
      return pgSql`${hex ?? String(value)}::text`;
    }
    case 'text':
      return pgSql`${String(value)}::text`;
    case 'int':
      return pgSql`${Math.trunc(Number(value))}::int`;
    case 'bigint':
      return pgSql`${Math.trunc(Number(value))}::bigint`;
    case 'bigint_array':
      return pgSql`${(value as unknown[]).map((n) => Math.trunc(Number(n)))}::bigint[]`;
    case 'decimal':
      return pgSql`${String(value)}::numeric`;
    case 'bool':
      return pgSql`${Boolean(value)}::boolean`;
    case 'date':
      return pgUtcBind(value as Date | string | number);
  }
}

function bindArrayParam(values: unknown[], kind: ColumnKind): PgSqlFragment {
  switch (kind) {
    case 'objectid':
    case 'point_user_id':
    case 'text':
      return pgSql`${values.map((v) =>
        kind === 'objectid' || kind === 'point_user_id'
          ? (tryObjectIdHex(v) ?? String(v))
          : String(v),
      )}::text[]`;
    case 'int':
      return pgSql`${values.map((v) => Math.trunc(Number(v)))}::int[]`;
    case 'bigint':
      return pgSql`${values.map((v) => Math.trunc(Number(v)))}::bigint[]`;
    case 'decimal':
      return pgSql`${values.map((v) => String(v))}::numeric[]`;
    case 'bool':
      return pgSql`${values.map(Boolean)}::boolean[]`;
    case 'date':
      return pgSql`${values.map((v) =>
        (v instanceof Date ? v : new Date(String(v))).toISOString(),
      )}::timestamptz[]`;
    case 'bigint_array':
      throw new TypeError('Array membership on bigint_array is not supported');
  }
}

function compileFieldEquality(
  spec: ColumnSpec,
  value: unknown,
  negate = false,
): PgSqlFragment {
  const col = pgRaw(spec.column);
  if (value === null) {
    if (spec.storedMarker) {
      return negate
        ? pgSql`${col} IS NOT NULL`
        : pgSql`(${col} IS NULL AND ${pgRaw(spec.storedMarker)} IS TRUE)`;
    }
    return negate ? pgSql`${col} IS NOT NULL` : pgSql`${col} IS NULL`;
  }
  if (spec.kind === 'point_user_id') {
    const hex = tryObjectIdHex(value);
    const kindTag = hex ? 'objectid' : 'string';
    const textVal = hex ?? String(value);
    return negate
      ? pgSql`NOT (user_id = ${textVal} AND user_id_kind = ${kindTag})`
      : pgSql`(user_id = ${textVal} AND user_id_kind = ${kindTag})`;
  }
  if (spec.kind === 'objectid') {
    const hex = tryObjectIdHex(value);
    if (!hex) {
      // A non-ObjectId scalar cannot match a stored ObjectId row.
      return negate ? pgSql`TRUE` : pgSql`FALSE`;
    }
    return negate
      ? pgSql`(${col} IS NULL OR ${col} <> ${hex})`
      : pgSql`${col} = ${hex}`;
  }
  const bound = bindTypedValue(value, spec.kind);
  return negate
    ? pgSql`(${col} IS NULL OR ${col} <> ${bound})`
    : pgSql`${col} = ${bound}`;
}

function compileInList(
  spec: ColumnSpec,
  values: unknown[],
  negate: boolean,
): PgSqlFragment {
  const hasNull = values.some((v) => v === null || v === undefined);
  const nonNull = values.filter((v) => v !== null && v !== undefined);
  if (spec.kind === 'point_user_id') {
    if (values.length === 0) return negate ? pgSql`TRUE` : pgSql`FALSE`;
    const parts = nonNull.map((v) => compileFieldEquality(spec, v, false));
    if (parts.length === 0) return negate ? pgSql`FALSE` : pgSql`FALSE`;
    const joined = pgJoin(parts, ' OR ');
    return negate ? pgSql`NOT (${joined})` : pgSql`(${joined})`;
  }
  const col = pgRaw(spec.column);
  const usable =
    spec.kind === 'objectid'
      ? nonNull.filter((v) => tryObjectIdHex(v) !== null)
      : nonNull;
  if (!hasNull && usable.length === 0) {
    return negate ? pgSql`TRUE` : pgSql`FALSE`;
  }
  const listClause =
    usable.length > 0
      ? pgSql`${col} = ANY(${bindArrayParam(usable, spec.kind)})`
      : pgSql`FALSE`;
  if (!negate) {
    if (hasNull && spec.storedMarker) {
      return pgSql`(${listClause} OR (${col} IS NULL AND ${pgRaw(spec.storedMarker)} IS TRUE))`;
    }
    return hasNull ? pgSql`(${listClause} OR ${col} IS NULL)` : listClause;
  }
  if (hasNull) {
    return usable.length > 0
      ? pgSql`(${col} IS NOT NULL AND NOT (${col} = ANY(${bindArrayParam(usable, spec.kind)})))`
      : pgSql`${col} IS NOT NULL`;
  }
  return pgSql`(${col} IS NULL OR NOT (${col} = ANY(${bindArrayParam(usable, spec.kind)})))`;
}

function compileRegexPredicate(
  col: PgRawSql,
  rawPattern: unknown,
  options = '',
): PgSqlFragment {
  const pattern =
    rawPattern instanceof RegExp ? rawPattern.source : String(rawPattern);
  const caseInsensitive =
    (rawPattern instanceof RegExp && rawPattern.flags.includes('i')) ||
    options.includes('i');
  return caseInsensitive
    ? pgSql`${col} ~* ${pattern}`
    : pgSql`${col} ~ ${pattern}`;
}

function compileOperatorCondition(
  spec: ColumnSpec,
  ops: Record<string, unknown>,
): PgSqlFragment {
  const col = pgRaw(spec.column);
  const parts: PgSqlFragment[] = [];
  if ('$regex' in ops) {
    const options = typeof ops.$options === 'string' ? ops.$options : '';
    parts.push(compileRegexPredicate(col, ops.$regex, options));
  }
  for (const [op, rawVal] of Object.entries(ops)) {
    if (op === '$regex' || op === '$options') continue;
    switch (op) {
      case '$eq':
        parts.push(compileFieldEquality(spec, rawVal, false));
        break;
      case '$ne':
        parts.push(compileFieldEquality(spec, rawVal, true));
        break;
      case '$in':
        parts.push(
          compileInList(spec, Array.isArray(rawVal) ? rawVal : [], false),
        );
        break;
      case '$nin':
        parts.push(
          compileInList(spec, Array.isArray(rawVal) ? rawVal : [], true),
        );
        break;
      case '$gt':
        parts.push(
          rawVal === null || rawVal === undefined
            ? pgSql`FALSE`
            : pgSql`${col} > ${bindTypedValue(rawVal, spec.kind)}`,
        );
        break;
      case '$gte':
        parts.push(
          rawVal === null || rawVal === undefined
            ? pgSql`FALSE`
            : pgSql`${col} >= ${bindTypedValue(rawVal, spec.kind)}`,
        );
        break;
      case '$lt':
        parts.push(
          rawVal === null || rawVal === undefined
            ? pgSql`FALSE`
            : pgSql`${col} < ${bindTypedValue(rawVal, spec.kind)}`,
        );
        break;
      case '$lte':
        parts.push(
          rawVal === null || rawVal === undefined
            ? pgSql`FALSE`
            : pgSql`${col} <= ${bindTypedValue(rawVal, spec.kind)}`,
        );
        break;
      case '$exists':
        if (rawVal === false) {
          parts.push(
            spec.storedMarker
              ? pgSql`(${col} IS NULL AND (${pgRaw(spec.storedMarker)} IS NULL OR ${pgRaw(spec.storedMarker)} IS FALSE))`
              : pgSql`${col} IS NULL`,
          );
        } else {
          parts.push(
            spec.storedMarker
              ? pgSql`(${col} IS NOT NULL OR ${pgRaw(spec.storedMarker)} IS TRUE)`
              : pgSql`${col} IS NOT NULL`,
          );
        }
        break;
      default:
        throw new TypeError(`Unsupported filter operator: ${op}`);
    }
  }
  if (parts.length === 0) return pgSql`TRUE`;
  return parts.length === 1 ? parts[0] : pgSql`(${pgJoin(parts, ' AND ')})`;
}

function compileFilter(
  filter: Record<string, unknown>,
  columns: Record<string, ColumnSpec>,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$and' && Array.isArray(value)) {
      if (value.length === 0) continue;
      const sub = value.map((item) =>
        compileFilter(item as Record<string, unknown>, columns),
      );
      clauses.push(pgSql`(${pgJoin(sub, ' AND ')})`);
      continue;
    }
    if (key === '$or' && Array.isArray(value)) {
      if (value.length === 0) {
        clauses.push(pgSql`FALSE`);
        continue;
      }
      const sub = value.map((item) =>
        compileFilter(item as Record<string, unknown>, columns),
      );
      clauses.push(pgSql`(${pgJoin(sub, ' OR ')})`);
      continue;
    }
    const spec = columns[key];
    if (!spec) {
      throw new TypeError(`Unsupported filter column: ${key}`);
    }
    if (value instanceof RegExp) {
      clauses.push(compileRegexPredicate(pgRaw(spec.column), value));
    } else if (isPlainObject(value)) {
      clauses.push(compileOperatorCondition(spec, value));
    } else {
      clauses.push(compileFieldEquality(spec, value, false));
    }
  }
  if (clauses.length === 0) return pgSql`TRUE`;
  return clauses.length === 1
    ? clauses[0]
    : pgSql`(${pgJoin(clauses, ' AND ')})`;
}

function splitUpdateDocument(update: Record<string, unknown>): {
  setFields: Record<string, unknown>;
  unsetFields: Record<string, unknown>;
  insertOnlyFields: Record<string, unknown>;
} {
  const hasOperators = Object.keys(update).some((k) => k.startsWith('$'));
  if (!hasOperators) {
    return { setFields: update, unsetFields: {}, insertOnlyFields: {} };
  }
  for (const op of Object.keys(update)) {
    if (op !== '$set' && op !== '$unset' && op !== '$setOnInsert') {
      throw new TypeError(`Unsupported update operator: ${op}`);
    }
  }
  return {
    setFields: isPlainObject(update.$set) ? update.$set : {},
    unsetFields: isPlainObject(update.$unset) ? update.$unset : {},
    insertOnlyFields: isPlainObject(update.$setOnInsert)
      ? update.$setOnInsert
      : {},
  };
}

function buildUpdateAssignments(
  update: Record<string, unknown>,
  columns: Record<string, ColumnSpec>,
): PgSqlFragment[] {
  const { setFields, unsetFields } = splitUpdateDocument(update);
  const assignments: PgSqlFragment[] = [];
  const handled = new Set<string>();

  for (const [key, value] of Object.entries(setFields)) {
    if (value === undefined) continue;
    const spec = columns[key];
    if (!spec) throw new TypeError(`Unsupported update column: ${key}`);
    if (handled.has(spec.column)) continue;
    handled.add(spec.column);
    assignments.push(
      pgSql`${pgRaw(spec.column)} = ${bindTypedValue(coerceScalar(value, spec.kind), spec.kind)}`,
    );
    if (spec.storedMarker) {
      assignments.push(pgSql`${pgRaw(spec.storedMarker)} = true`);
    }
  }

  for (const [key, value] of Object.entries(unsetFields)) {
    if (!value) continue;
    const spec = columns[key];
    if (!spec) throw new TypeError(`Unsupported unset column: ${key}`);
    if (handled.has(spec.column)) continue;
    handled.add(spec.column);
    assignments.push(pgSql`${pgRaw(spec.column)} = NULL`);
    if (spec.storedMarker) {
      assignments.push(pgSql`${pgRaw(spec.storedMarker)} = false`);
    }
  }

  return assignments;
}

type PgConversionRow = {
  id: string;
  conversion_id: string;
  conversion_id_kind: string;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string;
  merchant_id: string;
  source: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  merged_from_user_id: string | null;
  conversion_status: string;
  conversion_status_raw: unknown;
  datetime_conversion: unknown;
  currency: string;
  sale_amount: string;
  payout: string;
  flagged: boolean | null;
  flag_reason: string | null;
  admin_flag_reason_flagged: boolean | null;
  quest_synthetic_reward: boolean | null;
  lifecycle_transition_version: string | null;
  lifecycle_transition_id: string | null;
  lifecycle_occurred_at: unknown;
  created_at: unknown;
  updated_at: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type PgPurchasePointRow = {
  id: string;
  point: number;
  user_id: string;
  user_id_kind: string;
};

type PgPointRow = {
  id: string;
  user_id: string;
  user_id_kind: string;
  point: number;
  type: string;
  action: string | null;
  created_at: unknown;
  updated_at: unknown;
  idempotency_key: string | null;
};

type PgOfferRow = {
  id: string;
  merchant_id: string | null;
  extra_point: string | null;
};

type PgEventRow = {
  id: string;
  event_key: string;
  quest_id: string;
  conversion_id: string;
  canonical_provider_identity: string;
  user_id: string;
  status: string;
  classification: string;
  reason: string;
  frozen_score: string;
  delta: string;
  epoch: number;
  fx_currency: string;
  fx_rate_to_thb: string;
  fx_source: string;
  fx_as_of: unknown;
  source_payload_hash: string;
  score_input_hash: string;
  score_conversion_at: unknown;
  observed_at: unknown;
  projection_version: number;
  event_kind: string | null;
  replay_generation: number | null;
  created_at: unknown;
  updated_at: unknown;
};

type PgStateRow = {
  id: string;
  quest_id: string | null;
  conversion_id: string | null;
  canonical_provider_identity: string | null;
  user_id: string | null;
  projection_version: number | null;
  status: string;
  classification: string | null;
  reason: string | null;
  score_active: boolean | null;
  frozen_score: string | null;
  fx_currency: string | null;
  fx_rate_to_thb: string | null;
  fx_source: string | null;
  fx_as_of: unknown;
  epoch: number | null;
  merchant_id: string | null;
  source_payload_hash: string | null;
  score_input_hash: string | null;
  score_conversion_at: unknown;
  last_observed_at: unknown;
  source_transition_version: number | null;
  created_at: unknown;
  updated_at: unknown;
};

type PgProjectionRow = {
  id: string;
  quest_id: string | null;
  user_id: string | null;
  projection_version: number | null;
  conversion_points: string;
  merchant_bonus_points: string | null;
  threshold_bonus_points: string;
  referral_points: string;
  social_points: string;
  score: string | null;
  active_merchant_ids: unknown;
  source_high_water: string;
  point_source_high_water: string;
  projected_at: unknown;
  created_at: unknown;
  updated_at: unknown;
};

type PgLeaseRow = {
  id: string;
  lease_key: string | null;
  owner_token: string | null;
  expires_at: unknown;
  expires_at_stored: boolean;
  last_completed_at: unknown;
  last_completed_at_stored: boolean;
  point_scan_completed_at: unknown;
  last_completed_id: string | null;
  reconciliation_cursor_id: string | null;
  reconciliation_high_water_id: string | null;
  last_reconciliation_at: unknown;
  backoff_until: unknown;
  backoff_attempts: number | null;
  last_error_code: string | null;
  fenced_writes: number | null;
  created_at: unknown;
  updated_at: unknown;
};

function decodePointRow(row: PgPointRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
    user_id:
      row.user_id_kind === 'objectid' ? toObjectId(row.user_id) : row.user_id,
    point: Number(row.point),
    type: row.type,
  };
  if (row.action !== null) out.action = row.action;
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  if (row.idempotency_key !== null) out.idempotency_key = row.idempotency_key;
  return out;
}

function decodeEventRow(row: PgEventRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
    event_key: row.event_key,
    quest_id: toObjectId(row.quest_id),
    conversion_id: toObjectId(row.conversion_id),
    canonical_provider_identity: row.canonical_provider_identity,
    user_id: toObjectId(row.user_id),
    status: row.status,
    classification: row.classification,
    reason: row.reason,
    frozen_score: Number(row.frozen_score),
    delta: Number(row.delta),
    epoch: Number(row.epoch),
    fx_currency: row.fx_currency,
    fx_rate_to_thb: Number(row.fx_rate_to_thb),
    fx_source: row.fx_source,
    fx_as_of: parsePgDate(row.fx_as_of),
    source_payload_hash: row.source_payload_hash,
    score_input_hash: row.score_input_hash,
    score_conversion_at: parsePgDate(row.score_conversion_at),
    observed_at: parsePgDate(row.observed_at),
    projection_version: Number(row.projection_version),
  };
  if (row.event_kind !== null) out.event_kind = row.event_kind;
  if (row.replay_generation !== null) {
    out.replay_generation = Number(row.replay_generation);
  }
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function decodeStateRow(row: PgStateRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
    status: row.status,
  };
  if (row.quest_id !== null) out.quest_id = toObjectId(row.quest_id);
  if (row.conversion_id !== null) {
    out.conversion_id = toObjectId(row.conversion_id);
  }
  if (row.canonical_provider_identity !== null) {
    out.canonical_provider_identity = row.canonical_provider_identity;
  }
  if (row.user_id !== null) out.user_id = toObjectId(row.user_id);
  if (row.projection_version !== null) {
    out.projection_version = Number(row.projection_version);
  }
  if (row.classification !== null) out.classification = row.classification;
  if (row.reason !== null) out.reason = row.reason;
  if (row.score_active !== null) out.score_active = row.score_active;
  if (row.frozen_score !== null) out.frozen_score = Number(row.frozen_score);
  if (row.fx_currency !== null) out.fx_currency = row.fx_currency;
  if (row.fx_rate_to_thb !== null) {
    out.fx_rate_to_thb = Number(row.fx_rate_to_thb);
  }
  if (row.fx_source !== null) out.fx_source = row.fx_source;
  const fxAsOf = parsePgDate(row.fx_as_of);
  if (fxAsOf !== undefined) out.fx_as_of = fxAsOf;
  if (row.epoch !== null) out.epoch = Number(row.epoch);
  if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
  if (row.source_payload_hash !== null) {
    out.source_payload_hash = row.source_payload_hash;
  }
  if (row.score_input_hash !== null)
    out.score_input_hash = row.score_input_hash;
  const scoreConversionAt = parsePgDate(row.score_conversion_at);
  if (scoreConversionAt !== undefined) {
    out.score_conversion_at = scoreConversionAt;
  }
  const lastObservedAt = parsePgDate(row.last_observed_at);
  if (lastObservedAt !== undefined) out.last_observed_at = lastObservedAt;
  if (row.source_transition_version !== null) {
    out.source_transition_version = Number(row.source_transition_version);
  }
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function decodeProjectionRow(row: PgProjectionRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
    conversion_points: Number(row.conversion_points),
    threshold_bonus_points: Number(row.threshold_bonus_points),
    referral_points: Number(row.referral_points),
    social_points: Number(row.social_points),
    active_merchant_ids: Array.isArray(row.active_merchant_ids)
      ? row.active_merchant_ids.map(Number)
      : [],
    source_high_water: row.source_high_water,
    point_source_high_water: row.point_source_high_water,
  };
  if (row.quest_id !== null) out.quest_id = toObjectId(row.quest_id);
  if (row.user_id !== null) out.user_id = toObjectId(row.user_id);
  if (row.projection_version !== null) {
    out.projection_version = Number(row.projection_version);
  }
  if (row.merchant_bonus_points !== null) {
    out.merchant_bonus_points = Number(row.merchant_bonus_points);
  }
  if (row.score !== null) out.score = Number(row.score);
  const projectedAt = parsePgDate(row.projected_at);
  if (projectedAt !== undefined) out.projected_at = projectedAt;
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function decodeLeaseRow(row: PgLeaseRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
  };
  if (row.lease_key !== null) out.lease_key = row.lease_key;
  if (row.owner_token !== null) out.owner_token = row.owner_token;
  const expiresAt = parsePgDate(row.expires_at);
  if (expiresAt !== undefined) {
    out.expires_at = expiresAt;
  } else if (row.expires_at_stored) {
    out.expires_at = null;
  }
  const lastCompletedAt = parsePgDate(row.last_completed_at);
  if (lastCompletedAt !== undefined) {
    out.last_completed_at = lastCompletedAt;
  } else if (row.last_completed_at_stored) {
    out.last_completed_at = null;
  }
  const pointScanCompletedAt = parsePgDate(row.point_scan_completed_at);
  if (pointScanCompletedAt !== undefined) {
    out.point_scan_completed_at = pointScanCompletedAt;
  }
  if (row.last_completed_id !== null) {
    out.last_completed_id = toObjectId(row.last_completed_id);
  }
  if (row.reconciliation_cursor_id !== null) {
    out.reconciliation_cursor_id = toObjectId(row.reconciliation_cursor_id);
  }
  if (row.reconciliation_high_water_id !== null) {
    out.reconciliation_high_water_id = toObjectId(
      row.reconciliation_high_water_id,
    );
  }
  const lastReconciliationAt = parsePgDate(row.last_reconciliation_at);
  if (lastReconciliationAt !== undefined) {
    out.last_reconciliation_at = lastReconciliationAt;
  }
  const backoffUntil = parsePgDate(row.backoff_until);
  if (backoffUntil !== undefined) out.backoff_until = backoffUntil;
  if (row.backoff_attempts !== null) {
    out.backoff_attempts = Number(row.backoff_attempts);
  }
  if (row.last_error_code !== null) out.last_error_code = row.last_error_code;
  if (row.fenced_writes !== null) out.fenced_writes = Number(row.fenced_writes);
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

const EVENT_SELECT_COLUMNS = pgSql`
  id, event_key, quest_id, conversion_id, canonical_provider_identity, user_id,
  status, classification, reason, frozen_score, delta, epoch,
  fx_currency, fx_rate_to_thb, fx_source, ${pgUtcSelect('fx_as_of', 'fx_as_of')},
  source_payload_hash, score_input_hash,
  ${pgUtcSelect('score_conversion_at', 'score_conversion_at')},
  ${pgUtcSelect('observed_at', 'observed_at')},
  projection_version, event_kind, replay_generation,
  ${pgUtcSelect('created_at', 'created_at')},
  ${pgUtcSelect('updated_at', 'updated_at')}
`;

const STATE_SELECT_COLUMNS = pgSql`
  id, quest_id, conversion_id, canonical_provider_identity, user_id,
  projection_version, status, classification, reason, score_active,
  frozen_score, fx_currency, fx_rate_to_thb, fx_source,
  ${pgUtcSelect('fx_as_of', 'fx_as_of')},
  epoch, merchant_id, source_payload_hash, score_input_hash,
  ${pgUtcSelect('score_conversion_at', 'score_conversion_at')},
  ${pgUtcSelect('last_observed_at', 'last_observed_at')},
  source_transition_version,
  ${pgUtcSelect('created_at', 'created_at')},
  ${pgUtcSelect('updated_at', 'updated_at')}
`;

const PROJECTION_SELECT_COLUMNS = pgSql`
  id, quest_id, user_id, projection_version,
  conversion_points, merchant_bonus_points, threshold_bonus_points,
  referral_points, social_points, score, active_merchant_ids,
  source_high_water, point_source_high_water,
  ${pgUtcSelect('projected_at', 'projected_at')},
  ${pgUtcSelect('created_at', 'created_at')},
  ${pgUtcSelect('updated_at', 'updated_at')}
`;

const LEASE_SELECT_COLUMNS = pgSql`
  id, lease_key, owner_token,
  ${pgUtcSelect('expires_at', 'expires_at')}, expires_at_stored,
  ${pgUtcSelect('last_completed_at', 'last_completed_at')}, last_completed_at_stored,
  ${pgUtcSelect('point_scan_completed_at', 'point_scan_completed_at')},
  last_completed_id, reconciliation_cursor_id, reconciliation_high_water_id,
  ${pgUtcSelect('last_reconciliation_at', 'last_reconciliation_at')},
  ${pgUtcSelect('backoff_until', 'backoff_until')},
  backoff_attempts, last_error_code, fenced_writes,
  ${pgUtcSelect('created_at', 'created_at')},
  ${pgUtcSelect('updated_at', 'updated_at')}
`;

/**
 * Direct-`pg` PostgreSQL adapter for {@link QuestProvisionalScoreEnginePort}
 * backed by `quests` (`0030`), `conversions` (`0006`), `points` (`0003`),
 * `offers` (`0033`), and `quest_*` (`0018`).
 */
@Injectable()
export class PostgresQuestProvisionalScoreEngineAdapter extends QuestProvisionalScoreEnginePort {
  private readonly db: PgQueryExecutor;
  private readonly questsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly pointsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly eventsTable: PgRawSql;
  private readonly statesTable: PgRawSql;
  private readonly projectionsTable: PgRawSql;
  private readonly leasesTable: PgRawSql;

  constructor(
    @Inject(POSTGRES_POOL) pool: PgConnection,
    @Optional() schema?: string,
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.questsTable = pgTable('quests', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.pointsTable = pgTable('points', schema);
    this.offersTable = pgTable('offers', schema);
    this.eventsTable = pgTable('quest_conversion_score_events', schema);
    this.statesTable = pgTable('quest_conversion_score_states', schema);
    this.projectionsTable = pgTable('quest_user_score_projections', schema);
    this.leasesTable = pgTable('quest_provisional_score_leases', schema);
  }

  private executor(tx?: TransactionToken): PgQueryExecutor {
    return tx !== undefined ? postgresExecutorOf(tx) : this.db;
  }

  private duplicateError(
    error: unknown,
    tx?: TransactionToken,
  ): DuplicateKeyError {
    if (tx !== undefined) return postgresDuplicateIn(tx, error);
    return new DuplicateKeyError(undefined, { cause: error });
  }

  async findQuestById(id: unknown, tx?: TransactionToken): Promise<unknown> {
    const idHex = requireObjectIdHex(id);
    const rows = await this.executor(tx).query<PgQuestRow>(pgSql`
      SELECT ${pgQuestSelectColumns()}
      FROM ${this.questsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    return rows[0] ? decodeQuestRow(rows[0]) : null;
  }

  async findConversionById(
    id: unknown,
    tx?: TransactionToken,
  ): Promise<unknown> {
    const idHex = requireObjectIdHex(id);
    const rows = await this.executor(tx).query<PgConversionRow>(pgSql`
      SELECT
        id,
        conversion_id,
        conversion_id_kind,
        conversion_id_raw,
        provider_conversion_id,
        provider_account,
        offer_id,
        merchant_id,
        source,
        user_id,
        user_id_kind,
        user_id_raw,
        merged_from_user_id,
        conversion_status,
        conversion_status_raw,
        ${pgUtcSelect('datetime_conversion', 'datetime_conversion')},
        currency,
        sale_amount,
        payout,
        flagged,
        flag_reason,
        admin_flag_reason_flagged,
        quest_synthetic_reward,
        lifecycle_transition_version,
        lifecycle_transition_id,
        ${pgUtcSelect('lifecycle_occurred_at', 'lifecycle_occurred_at')},
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        stored_null_keys,
        stored_absent_keys
      FROM ${this.conversionsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    const absent = new Set(row.stored_absent_keys ?? []);
    const nulls = new Set(row.stored_null_keys ?? []);
    const out: Record<string, unknown> = {
      _id: toObjectId(row.id),
    };
    if (!absent.has('conversion_id')) {
      if (row.conversion_id_kind === 'null' || nulls.has('conversion_id')) {
        out.conversion_id = null;
      } else if (
        row.conversion_id_kind === 'raw' &&
        row.conversion_id_raw !== undefined
      ) {
        out.conversion_id = row.conversion_id_raw;
      } else {
        out.conversion_id = Number(row.conversion_id);
      }
    }
    if (!absent.has('offer_id')) out.offer_id = Number(row.offer_id);
    if (!absent.has('merchant_id')) out.merchant_id = Number(row.merchant_id);
    if (!absent.has('conversion_status')) {
      out.conversion_status =
        row.conversion_status_raw !== null &&
        row.conversion_status_raw !== undefined
          ? row.conversion_status_raw
          : row.conversion_status;
    }
    if (!absent.has('datetime_conversion')) {
      const dt = parsePgDate(row.datetime_conversion);
      if (dt !== undefined) out.datetime_conversion = dt;
    }
    if (!absent.has('currency')) out.currency = row.currency;
    if (!absent.has('sale_amount')) out.sale_amount = Number(row.sale_amount);
    if (!absent.has('payout')) out.payout = Number(row.payout);
    if (!absent.has('provider_conversion_id')) {
      if (row.provider_conversion_id !== null) {
        out.provider_conversion_id = row.provider_conversion_id;
      } else if (nulls.has('provider_conversion_id')) {
        out.provider_conversion_id = null;
      }
    }
    if (!absent.has('provider_account')) {
      if (row.provider_account !== null) {
        out.provider_account = row.provider_account;
      } else if (nulls.has('provider_account')) {
        out.provider_account = null;
      }
    }
    if (!absent.has('source')) {
      if (row.source !== null) out.source = row.source;
      else if (nulls.has('source')) out.source = null;
    }
    if (!absent.has('user_id')) {
      if (row.user_id_kind === 'objectid' && row.user_id !== null) {
        out.user_id = toObjectId(row.user_id);
      } else if (row.user_id_kind === 'string' && row.user_id !== null) {
        out.user_id = row.user_id;
      } else if (row.user_id_kind === 'raw' && row.user_id_raw !== undefined) {
        out.user_id = row.user_id_raw;
      } else if (row.user_id !== null) {
        out.user_id = toObjectId(row.user_id);
      } else if (nulls.has('user_id')) {
        out.user_id = null;
      }
    }
    if (row.merged_from_user_id !== null) {
      out.merged_from_user_id = toObjectId(row.merged_from_user_id);
    }
    if (row.flagged !== null) out.flagged = row.flagged;
    if (row.flag_reason !== null) out.flag_reason = row.flag_reason;
    if (row.admin_flag_reason_flagged !== null) {
      out.admin_flag_reason_flagged = row.admin_flag_reason_flagged;
    }
    if (row.quest_synthetic_reward !== null) {
      out.quest_synthetic_reward = row.quest_synthetic_reward;
    }
    if (row.lifecycle_transition_version !== null) {
      out.lifecycle_transition_version = Number(
        row.lifecycle_transition_version,
      );
    }
    if (row.lifecycle_transition_id !== null) {
      out.lifecycle_transition_id = row.lifecycle_transition_id;
    }
    const lifecycleOccurredAt = parsePgDate(row.lifecycle_occurred_at);
    if (lifecycleOccurredAt !== undefined) {
      out.lifecycle_occurred_at = lifecycleOccurredAt;
    }
    const createdAt = parsePgDate(row.created_at);
    if (createdAt !== undefined) out.createdAt = createdAt;
    const updatedAt = parsePgDate(row.updated_at);
    if (updatedAt !== undefined) out.updatedAt = updatedAt;
    return out;
  }

  async findState(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    const where = compileFilter(filter, STATE_COLUMNS);
    const rows = await this.executor(tx).query<PgStateRow>(pgSql`
      SELECT ${STATE_SELECT_COLUMNS}
      FROM ${this.statesTable}
      WHERE ${where}
      LIMIT 1
    `);
    return rows[0] ? decodeStateRow(rows[0]) : null;
  }

  async findPurchasePoints(conversionId: unknown): Promise<unknown[]> {
    const num = Number(conversionId);
    if (!Number.isFinite(num)) return [];
    const rows = await this.db.query<PgPurchasePointRow>(pgSql`
      SELECT id, point, user_id, user_id_kind
      FROM ${this.pointsTable}
      WHERE conversion_id = ${num}::double precision
        AND action = 'purchase'
        AND type = 'add'
      ORDER BY id ASC
      LIMIT 2
    `);
    return rows.map((row) => ({
      _id: toObjectId(row.id),
      point: Number(row.point),
      user_id:
        row.user_id_kind === 'objectid' ? toObjectId(row.user_id) : row.user_id,
    }));
  }

  async findProjection(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    const where = compileFilter(filter, PROJECTION_COLUMNS);
    const rows = await this.executor(tx).query<PgProjectionRow>(pgSql`
      SELECT ${PROJECTION_SELECT_COLUMNS}
      FROM ${this.projectionsTable}
      WHERE ${where}
      LIMIT 1
    `);
    return rows[0] ? decodeProjectionRow(rows[0]) : null;
  }

  async findEvent(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    const where = compileFilter(filter, EVENT_COLUMNS);
    const rows = await this.executor(tx).query<PgEventRow>(pgSql`
      SELECT ${EVENT_SELECT_COLUMNS}
      FROM ${this.eventsTable}
      WHERE ${where}
      LIMIT 1
    `);
    return rows[0] ? decodeEventRow(rows[0]) : null;
  }

  async countEvents(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<number> {
    const where = compileFilter(filter, EVENT_COLUMNS);
    const rows = await this.executor(tx).query<{ count: number }>(pgSql`
      SELECT count(*)::int AS count
      FROM ${this.eventsTable}
      WHERE ${where}
    `);
    return Number(rows[0]?.count ?? 0);
  }

  async createEvent(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void> {
    const idHex = tryObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const now = new Date();
    try {
      await this.executor(tx).execute(pgSql`
        INSERT INTO ${this.eventsTable} (
          id, event_key, quest_id, conversion_id, canonical_provider_identity,
          user_id, status, classification, reason, frozen_score, delta, epoch,
          fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
          source_payload_hash, score_input_hash, score_conversion_at,
          observed_at, projection_version, event_kind, replay_generation,
          created_at, updated_at
        ) VALUES (
          ${idHex},
          ${String(doc.event_key)},
          ${requireObjectIdHex(doc.quest_id)},
          ${requireObjectIdHex(doc.conversion_id)},
          ${String(doc.canonical_provider_identity)},
          ${requireObjectIdHex(doc.user_id)},
          ${String(doc.status)},
          ${String(doc.classification)},
          ${String(doc.reason)},
          ${bindTypedValue(doc.frozen_score, 'decimal')},
          ${bindTypedValue(doc.delta, 'decimal')},
          ${bindTypedValue(doc.epoch, 'int')},
          ${String(doc.fx_currency)},
          ${bindTypedValue(doc.fx_rate_to_thb, 'decimal')},
          ${String(doc.fx_source)},
          ${bindTypedValue(doc.fx_as_of, 'date')},
          ${String(doc.source_payload_hash)},
          ${String(doc.score_input_hash)},
          ${bindTypedValue(doc.score_conversion_at, 'date')},
          ${bindTypedValue(doc.observed_at, 'date')},
          ${bindTypedValue(doc.projection_version, 'int')},
          ${bindTypedValue(doc.event_kind ?? null, 'text')},
          ${bindTypedValue(doc.replay_generation ?? null, 'int')},
          ${bindTypedValue(doc.createdAt ?? doc.created_at ?? now, 'date')},
          ${bindTypedValue(doc.updatedAt ?? doc.updated_at ?? now, 'date')}
        )
      `);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw this.duplicateError(error, tx);
      }
      throw error;
    }
  }

  async updateState(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<{ matchedCount: number }> {
    const assignments = buildUpdateAssignments(update, STATE_COLUMNS);
    if (assignments.length === 0) return { matchedCount: 0 };
    const setObj = isPlainObject(update.$set) ? update.$set : {};
    if (setObj.updated_at === undefined && setObj.updatedAt === undefined) {
      assignments.push(pgSql`updated_at = ${pgUtcBind(new Date())}`);
    }
    const where = compileFilter(filter, STATE_COLUMNS);
    const count = await this.executor(tx).execute(pgSql`
      UPDATE ${this.statesTable}
      SET ${pgJoin(assignments, ', ')}
      WHERE ${where}
    `);
    return { matchedCount: count };
  }

  async createState(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void> {
    const idHex = tryObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const now = new Date();
    try {
      await this.executor(tx).execute(pgSql`
        INSERT INTO ${this.statesTable} (
          id, quest_id, conversion_id, canonical_provider_identity, user_id,
          projection_version, status, classification, reason, score_active,
          frozen_score, fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
          epoch, merchant_id, source_payload_hash, score_input_hash,
          score_conversion_at, last_observed_at, source_transition_version,
          created_at, updated_at
        ) VALUES (
          ${idHex},
          ${bindTypedValue(doc.quest_id ?? null, 'objectid')},
          ${bindTypedValue(doc.conversion_id ?? null, 'objectid')},
          ${bindTypedValue(doc.canonical_provider_identity ?? null, 'text')},
          ${bindTypedValue(doc.user_id ?? null, 'objectid')},
          ${bindTypedValue(doc.projection_version ?? null, 'int')},
          ${String(doc.status)},
          ${bindTypedValue(doc.classification ?? null, 'text')},
          ${bindTypedValue(doc.reason ?? null, 'text')},
          ${bindTypedValue(doc.score_active ?? null, 'bool')},
          ${bindTypedValue(doc.frozen_score ?? null, 'decimal')},
          ${bindTypedValue(doc.fx_currency ?? null, 'text')},
          ${bindTypedValue(doc.fx_rate_to_thb ?? null, 'decimal')},
          ${bindTypedValue(doc.fx_source ?? null, 'text')},
          ${bindTypedValue(doc.fx_as_of ?? null, 'date')},
          ${bindTypedValue(doc.epoch ?? null, 'int')},
          ${bindTypedValue(doc.merchant_id ?? null, 'bigint')},
          ${bindTypedValue(doc.source_payload_hash ?? null, 'text')},
          ${bindTypedValue(doc.score_input_hash ?? null, 'text')},
          ${bindTypedValue(doc.score_conversion_at ?? null, 'date')},
          ${bindTypedValue(doc.last_observed_at ?? null, 'date')},
          ${bindTypedValue(doc.source_transition_version ?? null, 'int')},
          ${bindTypedValue(doc.createdAt ?? doc.created_at ?? now, 'date')},
          ${bindTypedValue(doc.updatedAt ?? doc.updated_at ?? now, 'date')}
        )
      `);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw this.duplicateError(error, tx);
      }
      throw error;
    }
  }

  async findStates(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const where = compileFilter(filter, STATE_COLUMNS);
    const rows = await this.executor(tx).query<PgStateRow>(pgSql`
      SELECT ${STATE_SELECT_COLUMNS}
      FROM ${this.statesTable}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map(decodeStateRow);
  }

  async findOffers(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const where = compileFilter(filter, OFFER_FILTER_COLUMNS);
    const rows = await this.executor(tx).query<PgOfferRow>(pgSql`
      SELECT id, merchant_id, extra_point
      FROM ${this.offersTable}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: toObjectId(row.id) };
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      if (row.extra_point !== null) out.extra_point = Number(row.extra_point);
      return out;
    });
  }

  async findPoints(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const where = compileFilter(filter, POINT_FILTER_COLUMNS);
    const rows = await this.executor(tx).query<PgPointRow>(pgSql`
      SELECT
        id,
        user_id,
        user_id_kind,
        point,
        type,
        action,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        idempotency_key
      FROM ${this.pointsTable}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map(decodePointRow);
  }

  async upsertProjection(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<unknown> {
    const { setFields, insertOnlyFields } = splitUpdateDocument(update);
    const merged: Record<string, unknown> = {
      ...filter,
      ...insertOnlyFields,
      ...setFields,
    };
    const idHex =
      tryObjectIdHex(merged._id) ?? new Types.ObjectId().toHexString();
    const now = new Date();
    const updateAssignments = buildUpdateAssignments(
      { $set: setFields },
      PROJECTION_COLUMNS,
    );
    if (
      setFields.updated_at === undefined &&
      setFields.updatedAt === undefined
    ) {
      updateAssignments.push(pgSql`updated_at = ${pgUtcBind(now)}`);
    }
    const activeMerchantIds = Array.isArray(merged.active_merchant_ids)
      ? merged.active_merchant_ids.map((n) => Math.trunc(Number(n)))
      : [];
    try {
      const rows = await this.executor(tx).query<PgProjectionRow>(pgSql`
        INSERT INTO ${this.projectionsTable} (
          id, quest_id, user_id, projection_version,
          conversion_points, merchant_bonus_points, threshold_bonus_points,
          referral_points, social_points, score, active_merchant_ids,
          source_high_water, point_source_high_water, projected_at,
          created_at, updated_at
        ) VALUES (
          ${idHex},
          ${bindTypedValue(merged.quest_id ?? null, 'objectid')},
          ${bindTypedValue(merged.user_id ?? null, 'objectid')},
          ${bindTypedValue(merged.projection_version ?? null, 'int')},
          ${bindTypedValue(merged.conversion_points ?? 0, 'decimal')},
          ${bindTypedValue(merged.merchant_bonus_points ?? null, 'decimal')},
          ${bindTypedValue(merged.threshold_bonus_points ?? 0, 'decimal')},
          ${bindTypedValue(merged.referral_points ?? 0, 'decimal')},
          ${bindTypedValue(merged.social_points ?? 0, 'decimal')},
          ${bindTypedValue(merged.score ?? null, 'decimal')},
          ${activeMerchantIds}::bigint[],
          ${String(merged.source_high_water ?? '0')},
          ${String(merged.point_source_high_water ?? '0')},
          ${bindTypedValue(merged.projected_at ?? null, 'date')},
          ${bindTypedValue(merged.createdAt ?? merged.created_at ?? now, 'date')},
          ${bindTypedValue(merged.updatedAt ?? merged.updated_at ?? now, 'date')}
        )
        ON CONFLICT (quest_id, projection_version, user_id)
        DO UPDATE SET ${pgJoin(updateAssignments, ', ')}
        RETURNING ${PROJECTION_SELECT_COLUMNS}
      `);
      return rows[0] ? decodeProjectionRow(rows[0]) : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw this.duplicateError(error, tx);
      }
      throw error;
    }
  }

  async findPointById(id: unknown, tx?: TransactionToken): Promise<unknown> {
    const idHex = requireObjectIdHex(id);
    const rows = await this.executor(tx).query<PgPointRow>(pgSql`
      SELECT
        id,
        user_id,
        user_id_kind,
        point,
        type,
        action,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        idempotency_key
      FROM ${this.pointsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    return rows[0] ? decodePointRow(rows[0]) : null;
  }

  async findQuests(filter: Record<string, unknown>): Promise<unknown[]> {
    const where = compileFilter(filter, QUEST_FILTER_COLUMNS);
    const rows = await this.db.query<PgQuestRow>(pgSql`
      SELECT
        id,
        provisional_scoring_policy,
        provisional_scoring_state,
        provisional_scoring_projection_version,
        ${pgUtcSelect('provisional_scoring_window_start_at', 'provisional_scoring_window_start_at')},
        ${pgUtcSelect('provisional_scoring_window_end_exclusive_at', 'provisional_scoring_window_end_exclusive_at')},
        provisional_scoring_window_end_exclusive_at_is_null,
        ${pgUtcSelect('provisional_scoring_arrival_grace_end_at', 'provisional_scoring_arrival_grace_end_at')},
        ${pgUtcSelect('provisional_scoring_frozen_at', 'provisional_scoring_frozen_at')},
        provisional_scoring_economics_epoch
      FROM ${this.questsTable}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map((row) =>
      decodeQuestRow({
        ...row,
        name: null,
        reward_model: null,
        status: null,
        timezone: null,
        start_date: null,
        end_date: null,
        tasks: null,
        rewards: null,
      }),
    );
  }

  async acquirePointGapLease(
    leaseKey: string,
    now: Date,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<Record<string, unknown> | null> {
    const idHex = new Types.ObjectId().toHexString();
    const nowBind = pgUtcBind(now);
    const expiresBind = pgUtcBind(expiresAt);
    try {
      const rows = await this.db.query<PgLeaseRow>(pgSql`
        INSERT INTO ${this.leasesTable} (
          id, lease_key, owner_token,
          expires_at, expires_at_stored,
          last_completed_at_stored,
          backoff_attempts,
          created_at, updated_at
        ) VALUES (
          ${idHex}, ${leaseKey}, ${ownerToken},
          ${expiresBind}, true,
          false,
          0,
          ${nowBind}, ${nowBind}
        )
        ON CONFLICT (lease_key) DO UPDATE SET
          owner_token = EXCLUDED.owner_token,
          expires_at = EXCLUDED.expires_at,
          expires_at_stored = true,
          updated_at = EXCLUDED.updated_at
        WHERE (
          ${pgRaw('quest_provisional_score_leases.expires_at_stored')} = false
          OR ${pgRaw('quest_provisional_score_leases.expires_at')} <= ${nowBind}
          OR ${pgRaw('quest_provisional_score_leases.owner_token')} = ${ownerToken}
        )
        RETURNING ${LEASE_SELECT_COLUMNS}
      `);
      return rows[0] ? decodeLeaseRow(rows[0]) : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        return null;
      }
      throw error;
    }
  }

  async renewPointGapLease(
    leaseKey: string,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<{ matchedCount: number }> {
    const count = await this.db.execute(pgSql`
      UPDATE ${this.leasesTable}
      SET
        expires_at = ${pgUtcBind(expiresAt)},
        expires_at_stored = true,
        updated_at = ${pgUtcBind(new Date())}
      WHERE lease_key = ${leaseKey}
        AND owner_token = ${ownerToken}
    `);
    return { matchedCount: count };
  }

  async scanPointGap(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<unknown[]> {
    const bounded = Math.max(0, Math.trunc(Number(limit)));
    if (bounded === 0) return [];
    const where = compileFilter(filter, POINT_FILTER_COLUMNS);
    const rows = await this.db.query<PgPointRow>(pgSql`
      SELECT
        id,
        user_id,
        user_id_kind,
        point,
        type,
        action,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        idempotency_key
      FROM ${this.pointsTable}
      WHERE ${where}
      ORDER BY updated_at ASC NULLS FIRST, id ASC
      LIMIT ${bounded}
    `);
    return rows.map(decodePointRow);
  }

  async updatePointGapLease(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown> {
    const assignments = buildUpdateAssignments(update, LEASE_COLUMNS);
    if (assignments.length === 0) return { matchedCount: 0 };
    const where = compileFilter(filter, LEASE_COLUMNS);
    const count = await this.db.execute(pgSql`
      UPDATE ${this.leasesTable}
      SET ${pgJoin(assignments, ', ')}
      WHERE ${where}
    `);
    return { matchedCount: count };
  }
}
