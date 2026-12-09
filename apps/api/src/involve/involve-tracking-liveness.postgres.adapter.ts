import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { isValidObjectId, type Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  offerExtraCleanupExpr,
  offerStoredNullKeysExpr,
  parseIsoDateOrNull,
  utcCol,
} from './involve-deeplink.postgres';

const RESERVED_OFFER_EXTRA_KEYS = new Set([
  '_pg_null_fields',
  '_pg_raw_overrides',
  '_pg_source_is_null',
  '_pg_extra_field',
]);
import { TrackingLivenessInflightJobError } from './involve-tracking-liveness-errors';
import {
  InvolveTrackingLivenessPort,
  type OfferUpdateResult,
  type TrackingLivenessRunRow,
} from './involve-tracking-liveness.port';
import type { InvolveTrackingLivenessRunKind } from './schemas/involve-tracking-liveness-run.schema';

export type TrackingLivenessPgSyncFault =
  'offer-aggregate-sync' | 'offer-count-sync' | 'run-findOne-sync';

export type PostgresInvolveTrackingLivenessOptions = {
  onCommand?: (label: string) => void;
  syncFault?: TrackingLivenessPgSyncFault;
};

type ColType =
  | 'id'
  | 'text'
  | 'bigint'
  | 'integer'
  | 'boolean'
  | 'timestamptz'
  | 'jsonb_array';

type ColDef = {
  col: string;
  type: ColType;
};

const OFFER_COLUMNS: Record<string, ColDef> = {
  _id: { col: 'id', type: 'id' },
  id: { col: 'id', type: 'id' },
  source: { col: 'source', type: 'text' },
  offer_id: { col: 'offer_id', type: 'bigint' },
  merchant_id: { col: 'merchant_id', type: 'bigint' },
  offer_name: { col: 'offer_name', type: 'text' },
  offer_name_display: { col: 'offer_name_display', type: 'text' },
  provider_offer_id: { col: 'provider_offer_id', type: 'bigint' },
  provider_merchant_id: { col: 'provider_merchant_id', type: 'bigint' },
  tracking_link: { col: 'tracking_link', type: 'text' },
  disabled: { col: 'disabled', type: 'boolean' },
  status: { col: 'status', type: 'text' },
  partner_availability: { col: 'partner_availability', type: 'text' },
  cashback_allowed: { col: 'cashback_allowed', type: 'boolean' },
  is_global: { col: 'is_global', type: 'boolean' },
  countries_iso: { col: 'countries_iso', type: 'jsonb_array' },
  tracking_hop_class: { col: 'tracking_hop_class', type: 'text' },
  tracking_hop_probed_at: {
    col: 'tracking_hop_probed_at',
    type: 'timestamptz',
  },
  tracking_hop_status: { col: 'tracking_hop_status', type: 'integer' },
  tracking_hop_host: { col: 'tracking_hop_host', type: 'text' },
  tracking_hop_error: { col: 'tracking_hop_error', type: 'text' },
  tracking_hop_remap_previous_offer_id: {
    col: 'tracking_hop_remap_previous_offer_id',
    type: 'bigint',
  },
  tracking_hop_remap_next_offer_id: {
    col: 'tracking_hop_remap_next_offer_id',
    type: 'bigint',
  },
  tracking_relinked_at: { col: 'tracking_relinked_at', type: 'timestamptz' },
  tracking_relink_from_offer_id: {
    col: 'tracking_relink_from_offer_id',
    type: 'bigint',
  },
  tracking_relink_to_offer_id: {
    col: 'tracking_relink_to_offer_id',
    type: 'bigint',
  },
  tracking_liveness_applied_by_type: {
    col: 'tracking_liveness_applied_by_type',
    type: 'text',
  },
  tracking_liveness_applied_by_id: {
    col: 'tracking_liveness_applied_by_id',
    type: 'text',
  },
  tracking_liveness_applied_by_label: {
    col: 'tracking_liveness_applied_by_label',
    type: 'text',
  },
  tracking_liveness_applied_at: {
    col: 'tracking_liveness_applied_at',
    type: 'timestamptz',
  },
  tracking_liveness_unhide_override_reason: {
    col: 'tracking_liveness_unhide_override_reason',
    type: 'text',
  },
  tracking_liveness_skip_auto_hide: {
    col: 'tracking_liveness_skip_auto_hide',
    type: 'boolean',
  },
  partner_hidden_reason: { col: 'partner_hidden_reason', type: 'text' },
  partner_hidden_at: { col: 'partner_hidden_at', type: 'timestamptz' },
  partner_hidden_by_type: { col: 'partner_hidden_by_type', type: 'text' },
  partner_hidden_by_id: { col: 'partner_hidden_by_id', type: 'text' },
  partner_hidden_by_label: { col: 'partner_hidden_by_label', type: 'text' },
  partner_hidden_was_live: { col: 'partner_hidden_was_live', type: 'boolean' },
  partner_last_synced_at: {
    col: 'partner_last_synced_at',
    type: 'timestamptz',
  },
  partner_last_sync_state: { col: 'partner_last_sync_state', type: 'text' },
  partner_last_sync_error: { col: 'partner_last_sync_error', type: 'text' },
  createdAt: { col: 'created_at', type: 'timestamptz' },
  updatedAt: { col: 'updated_at', type: 'timestamptz' },
};

const RUN_COLUMNS: Record<string, ColDef> = {
  _id: { col: 'id', type: 'id' },
  kind: { col: 'kind', type: 'text' },
  status: { col: 'status', type: 'text' },
  total: { col: 'total', type: 'integer' },
  completed: { col: 'completed', type: 'integer' },
  counts: { col: 'counts', type: 'jsonb_array' },
  error_code: { col: 'error_code', type: 'text' },
  started_at: { col: 'started_at', type: 'timestamptz' },
  finished_at: { col: 'finished_at', type: 'timestamptz' },
  progressed_at: { col: 'progressed_at', type: 'timestamptz' },
  actor_type: { col: 'actor_type', type: 'text' },
  actor_id: { col: 'actor_id', type: 'text' },
  actor_label: { col: 'actor_label', type: 'text' },
  country_set: { col: 'country_set', type: 'jsonb_array' },
  createdAt: { col: 'created_at', type: 'timestamptz' },
  updatedAt: { col: 'updated_at', type: 'timestamptz' },
};

const OFFER_SELECT_SQL = [
  'id',
  'source',
  'source_kind',
  'offer_id',
  'offer_id_kind',
  'offer_id_raw',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'provider_offer_id',
  'provider_offer_id_kind',
  'provider_offer_id_raw',
  'provider_merchant_id',
  'provider_merchant_id_kind',
  'provider_merchant_id_raw',
  'tracking_link',
  'disabled',
  'disabled_text',
  'status',
  'partner_availability',
  'cashback_allowed',
  'is_global',
  'countries_iso',
  'tracking_hop_class',
  utcCol('tracking_hop_probed_at'),
  'tracking_hop_status',
  'tracking_hop_host',
  'tracking_hop_error',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  utcCol('tracking_relinked_at'),
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'tracking_liveness_applied_by_type',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_by_label',
  utcCol('tracking_liveness_applied_at'),
  'tracking_liveness_unhide_override_reason',
  'tracking_liveness_skip_auto_hide',
  'partner_hidden_reason',
  utcCol('partner_hidden_at'),
  'partner_hidden_by_type',
  'partner_hidden_by_id',
  'partner_hidden_by_label',
  'partner_hidden_was_live',
  utcCol('partner_last_synced_at'),
  'partner_last_sync_state',
  'partner_last_sync_error',
  utcCol('created_at'),
  utcCol('updated_at'),
  'stored_null_keys',
  'extra',
].join(', ');

const RUN_SELECT_SQL = [
  'id',
  'kind',
  'status',
  'total',
  'completed',
  'counts',
  'error_code',
  utcCol('started_at'),
  utcCol('finished_at'),
  utcCol('progressed_at'),
  'actor_type',
  'actor_id',
  'actor_label',
  'country_set',
  utcCol('created_at'),
  utcCol('updated_at'),
].join(', ');

function lazyThenable<T>(start: () => Promise<T>): Promise<T> {
  let promise: Promise<T> | undefined;
  const run = (): Promise<T> => (promise ??= start());
  return {
    then(onFulfilled, onRejected) {
      return run().then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return run().catch(onRejected);
    },
    finally(onFinally) {
      return run().finally(onFinally);
    },
    [Symbol.toStringTag]: 'Promise',
  } as Promise<T>;
}

function isPgErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function serializeScalar(val: unknown, def: ColDef): unknown {
  if (val === null || val === undefined) return null;
  if (def.type === 'id') return String(val);
  if (def.type === 'bigint') return String(Number(val));
  if (def.type === 'timestamptz') {
    return val instanceof Date
      ? val.toISOString()
      : new Date(String(val)).toISOString();
  }
  return val;
}

function castParam(val: unknown, def: ColDef): PgSqlFragment {
  const rawVal = serializeScalar(val, def);
  switch (def.type) {
    case 'bigint':
      return pgSql`${rawVal as string}::bigint`;
    case 'integer':
      return pgSql`${rawVal as number}::integer`;
    case 'boolean':
      return pgSql`${rawVal as boolean}::boolean`;
    case 'timestamptz':
      return pgSql`${rawVal as string}::timestamptz`;
    default:
      return pgSql`${rawVal as string}::text`;
  }
}

function castArrayParam(values: unknown[], def: ColDef): PgSqlFragment {
  const serialized = values.map((v) => serializeScalar(v, def));
  switch (def.type) {
    case 'bigint':
      return pgSql`${serialized as string[]}::bigint[]`;
    case 'integer':
      return pgSql`${serialized as number[]}::integer[]`;
    case 'boolean':
      return pgSql`${serialized as boolean[]}::boolean[]`;
    case 'timestamptz':
      return pgSql`${serialized as string[]}::timestamptz[]`;
    default:
      return pgSql`${serialized as string[]}::text[]`;
  }
}

function compileFieldPredicate(
  field: string,
  val: unknown,
  def: ColDef,
  hasStoredNullKeys: boolean,
): PgSqlFragment {
  const col = pgRaw(def.col);

  if (val === null || val === undefined) {
    return pgSql`${col} IS NULL`;
  }

  const isPlainOperatorObj =
    typeof val === 'object' &&
    val !== null &&
    !(val instanceof Date) &&
    !Array.isArray(val) &&
    !('_bsontype' in val) &&
    Object.keys(val).some((k) => k.startsWith('$'));

  if (!isPlainOperatorObj) {
    if (def.type === 'id' && !isValidObjectId(val)) {
      return pgSql`FALSE`;
    }
    return pgSql`${col} = ${castParam(val, def)}`;
  }

  const op = val as Record<string, unknown>;
  const parts: PgSqlFragment[] = [];

  for (const opKey of Object.keys(op)) {
    if (opKey === '$options') continue;
    switch (opKey) {
      case '$ne': {
        if (op.$ne === null) {
          parts.push(pgSql`${col} IS NOT NULL`);
        } else {
          parts.push(
            pgSql`(${col} IS NULL OR ${col} <> ${castParam(op.$ne, def)})`,
          );
        }
        break;
      }
      case '$in': {
        const list = Array.isArray(op.$in) ? op.$in : [];
        if (list.length === 0) {
          parts.push(pgSql`FALSE`);
          break;
        }
        const hasNull = list.some(
          (item) => item === null || item === undefined,
        );
        const nonNull = list.filter(
          (item) => item !== null && item !== undefined,
        );
        if (def.type === 'jsonb_array') {
          const textVals = nonNull.map((v) => String(v));
          if (textVals.length === 0) {
            parts.push(hasNull ? pgSql`${col} IS NULL` : pgSql`FALSE`);
          } else {
            const matchJson = pgSql`(jsonb_typeof(${col}) = 'array' AND ${col} ?| ${textVals}::text[])`;
            parts.push(
              hasNull ? pgSql`(${col} IS NULL OR ${matchJson})` : matchJson,
            );
          }
          break;
        }
        const validNonNull =
          def.type === 'id'
            ? nonNull.filter((item) => isValidObjectId(item))
            : nonNull;
        if (validNonNull.length === 0) {
          parts.push(hasNull ? pgSql`${col} IS NULL` : pgSql`FALSE`);
        } else {
          const anyExpr = pgSql`${col} = ANY(${castArrayParam(validNonNull, def)})`;
          parts.push(hasNull ? pgSql`(${col} IS NULL OR ${anyExpr})` : anyExpr);
        }
        break;
      }
      case '$nin': {
        const list = Array.isArray(op.$nin) ? op.$nin : [];
        if (list.length === 0) {
          parts.push(pgSql`TRUE`);
          break;
        }
        const hasNull = list.some(
          (item) => item === null || item === undefined,
        );
        const nonNull = list.filter(
          (item) => item !== null && item !== undefined,
        );
        if (nonNull.length === 0) {
          parts.push(hasNull ? pgSql`${col} IS NOT NULL` : pgSql`TRUE`);
        } else {
          const notAnyExpr = pgSql`${col} <> ALL(${castArrayParam(nonNull, def)})`;
          parts.push(
            hasNull
              ? pgSql`(${col} IS NOT NULL AND ${notAnyExpr})`
              : pgSql`(${col} IS NULL OR ${notAnyExpr})`,
          );
        }
        break;
      }
      case '$exists': {
        const exists = Boolean(op.$exists);
        if (hasStoredNullKeys) {
          parts.push(
            exists
              ? pgSql`(${col} IS NOT NULL OR ${field} = ANY(COALESCE(stored_null_keys, ARRAY[]::text[])))`
              : pgSql`(${col} IS NULL AND NOT (${field} = ANY(COALESCE(stored_null_keys, ARRAY[]::text[]))))`,
          );
        } else {
          parts.push(
            exists ? pgSql`${col} IS NOT NULL` : pgSql`${col} IS NULL`,
          );
        }
        break;
      }
      case '$type': {
        if (op.$type === 'string') {
          parts.push(pgSql`${col} IS NOT NULL`);
        } else if (op.$type === 'null') {
          parts.push(pgSql`${col} IS NULL`);
        } else {
          throw new Error(
            `Unsupported $type in tracking liveness filter: ${String(op.$type)}`,
          );
        }
        break;
      }
      case '$regex': {
        const pattern = String(op.$regex);
        const options = typeof op.$options === 'string' ? op.$options : '';
        parts.push(
          options.includes('i')
            ? pgSql`${col} ~* ${pattern}`
            : pgSql`${col} ~ ${pattern}`,
        );
        break;
      }
      case '$lt': {
        parts.push(pgSql`${col} < ${castParam(op.$lt, def)}`);
        break;
      }
      case '$lte': {
        parts.push(pgSql`${col} <= ${castParam(op.$lte, def)}`);
        break;
      }
      case '$gt': {
        parts.push(pgSql`${col} > ${castParam(op.$gt, def)}`);
        break;
      }
      case '$gte': {
        parts.push(pgSql`${col} >= ${castParam(op.$gte, def)}`);
        break;
      }
      default:
        throw new Error(
          `Unsupported operator in tracking liveness filter: ${opKey}`,
        );
    }
  }

  return parts.length === 1 ? parts[0] : pgSql`(${pgJoin(parts, ' AND ')})`;
}

function compileFilter(
  filter: Record<string, unknown>,
  columns: Record<string, ColDef>,
  hasStoredNullKeys: boolean,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') {
      const items = (value as Record<string, unknown>[]) ?? [];
      if (items.length === 0) continue;
      const compiled = items.map((sub) =>
        compileFilter(sub, columns, hasStoredNullKeys),
      );
      clauses.push(pgSql`(${pgJoin(compiled, ' AND ')})`);
      continue;
    }
    if (key === '$or') {
      const items = (value as Record<string, unknown>[]) ?? [];
      if (items.length === 0) {
        clauses.push(pgSql`FALSE`);
        continue;
      }
      const compiled = items.map((sub) =>
        compileFilter(sub, columns, hasStoredNullKeys),
      );
      clauses.push(pgSql`(${pgJoin(compiled, ' OR ')})`);
      continue;
    }
    const def = columns[key];
    if (!def) {
      throw new Error(`Unsupported filter column in tracking liveness: ${key}`);
    }
    clauses.push(compileFieldPredicate(key, value, def, hasStoredNullKeys));
  }
  return clauses.length === 0 ? pgSql`TRUE` : pgJoin(clauses, ' AND ');
}

function mapOfferRow(
  row: Record<string, unknown>,
  selectFields?: ReadonlySet<string>,
): Record<string, unknown> {
  const extraObj =
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
      ? (row.extra as Record<string, unknown>)
      : {};
  const rawOverrides =
    extraObj._pg_raw_overrides !== null &&
    extraObj._pg_raw_overrides !== undefined &&
    typeof extraObj._pg_raw_overrides === 'object' &&
    !Array.isArray(extraObj._pg_raw_overrides)
      ? (extraObj._pg_raw_overrides as Record<string, unknown>)
      : {};
  const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
  const pgNullFields = extraObj._pg_null_fields;
  if (Array.isArray(pgNullFields)) {
    for (const k of pgNullFields) {
      if (typeof k === 'string') nullKeys.add(k);
    }
  } else if (pgNullFields !== null && typeof pgNullFields === 'object') {
    for (const [k, v] of Object.entries(
      pgNullFields as Record<string, unknown>,
    )) {
      if (v) nullKeys.add(k);
    }
  }

  const out: Record<string, unknown> = {};
  const want = (field: string) => !selectFields || selectFields.has(field);

  if (want('_id')) out._id = String(row.id);

  const assignField = (
    outKey: string,
    dbKey: string,
    kind: 'raw' | 'number' | 'date',
  ) => {
    if (!want(outKey)) return;
    if (Object.prototype.hasOwnProperty.call(rawOverrides, outKey)) {
      out[outKey] = rawOverrides[outKey];
      return;
    }
    const v = row[dbKey];
    if (v !== null && v !== undefined) {
      if (kind === 'number') out[outKey] = Number(v);
      else if (kind === 'date') {
        const d = parseIsoDateOrNull(v);
        if (d !== null) out[outKey] = d;
      } else {
        out[outKey] = v;
      }
    } else if (nullKeys.has(outKey) || nullKeys.has(dbKey)) {
      out[outKey] = null;
    }
  };

  const assignNumberWithCompat = (
    outKey: string,
    dbKey: string,
    kindCol: string,
    rawCol: string,
  ) => {
    if (!want(outKey)) return;
    const compatKind = row[kindCol];
    if (compatKind === 'null') {
      out[outKey] = null;
      return;
    }
    if (
      (compatKind === 'string' || compatKind === 'raw') &&
      row[rawCol] !== null &&
      row[rawCol] !== undefined
    ) {
      out[outKey] = row[rawCol];
      return;
    }
    assignField(outKey, dbKey, 'number');
  };

  if (want('source')) {
    if (
      row.source !== null &&
      row.source !== undefined &&
      row.source_kind !== 'null'
    ) {
      out.source = row.source;
    } else if (Object.prototype.hasOwnProperty.call(rawOverrides, 'source')) {
      out.source = rawOverrides.source;
    } else if (
      row.source_kind === 'null' ||
      extraObj._pg_source_is_null === true ||
      nullKeys.has('source')
    ) {
      out.source = null;
    }
  }
  assignNumberWithCompat(
    'offer_id',
    'offer_id',
    'offer_id_kind',
    'offer_id_raw',
  );
  assignField('merchant_id', 'merchant_id', 'number');
  assignField('offer_name', 'offer_name', 'raw');
  assignField('offer_name_display', 'offer_name_display', 'raw');
  assignNumberWithCompat(
    'provider_offer_id',
    'provider_offer_id',
    'provider_offer_id_kind',
    'provider_offer_id_raw',
  );
  assignNumberWithCompat(
    'provider_merchant_id',
    'provider_merchant_id',
    'provider_merchant_id_kind',
    'provider_merchant_id_raw',
  );
  assignField('tracking_link', 'tracking_link', 'raw');
  if (want('disabled')) {
    if (row.disabled !== null && row.disabled !== undefined) {
      out.disabled = row.disabled;
    } else if (row.disabled_text !== null && row.disabled_text !== undefined) {
      out.disabled = row.disabled_text;
    } else if (Object.prototype.hasOwnProperty.call(rawOverrides, 'disabled')) {
      out.disabled = rawOverrides.disabled;
    } else if (nullKeys.has('disabled')) {
      out.disabled = null;
    }
  }
  assignField('status', 'status', 'raw');
  assignField('partner_availability', 'partner_availability', 'raw');
  assignField('cashback_allowed', 'cashback_allowed', 'raw');
  assignField('is_global', 'is_global', 'raw');
  assignField('countries_iso', 'countries_iso', 'raw');
  assignField('tracking_hop_class', 'tracking_hop_class', 'raw');
  assignField('tracking_hop_probed_at', 'tracking_hop_probed_at', 'date');
  assignField('tracking_hop_status', 'tracking_hop_status', 'number');
  assignField('tracking_hop_host', 'tracking_hop_host', 'raw');
  assignField('tracking_hop_error', 'tracking_hop_error', 'raw');
  assignField(
    'tracking_hop_remap_previous_offer_id',
    'tracking_hop_remap_previous_offer_id',
    'number',
  );
  assignField(
    'tracking_hop_remap_next_offer_id',
    'tracking_hop_remap_next_offer_id',
    'number',
  );
  assignField('tracking_relinked_at', 'tracking_relinked_at', 'date');
  assignField(
    'tracking_relink_from_offer_id',
    'tracking_relink_from_offer_id',
    'number',
  );
  assignField(
    'tracking_relink_to_offer_id',
    'tracking_relink_to_offer_id',
    'number',
  );
  assignField(
    'tracking_liveness_applied_by_type',
    'tracking_liveness_applied_by_type',
    'raw',
  );
  assignField(
    'tracking_liveness_applied_by_id',
    'tracking_liveness_applied_by_id',
    'raw',
  );
  assignField(
    'tracking_liveness_applied_by_label',
    'tracking_liveness_applied_by_label',
    'raw',
  );
  assignField(
    'tracking_liveness_applied_at',
    'tracking_liveness_applied_at',
    'date',
  );
  assignField(
    'tracking_liveness_unhide_override_reason',
    'tracking_liveness_unhide_override_reason',
    'raw',
  );
  assignField(
    'tracking_liveness_skip_auto_hide',
    'tracking_liveness_skip_auto_hide',
    'raw',
  );
  assignField('partner_hidden_reason', 'partner_hidden_reason', 'raw');
  assignField('partner_hidden_at', 'partner_hidden_at', 'date');
  assignField('partner_hidden_by_type', 'partner_hidden_by_type', 'raw');
  assignField('partner_hidden_by_id', 'partner_hidden_by_id', 'raw');
  assignField('partner_hidden_by_label', 'partner_hidden_by_label', 'raw');
  assignField('partner_hidden_was_live', 'partner_hidden_was_live', 'raw');
  assignField('partner_last_synced_at', 'partner_last_synced_at', 'date');
  assignField('partner_last_sync_state', 'partner_last_sync_state', 'raw');
  assignField('partner_last_sync_error', 'partner_last_sync_error', 'raw');
  assignField('createdAt', 'created_at', 'date');
  assignField('updatedAt', 'updated_at', 'date');

  for (const [k, v] of Object.entries(rawOverrides)) {
    if (want(k) && !(k in out)) out[k] = v;
  }
  for (const [k, v] of Object.entries(extraObj)) {
    if (RESERVED_OFFER_EXTRA_KEYS.has(k)) continue;
    if (want(k) && !(k in out)) out[k] = v;
  }
  return out;
}

function mapRunRow(row: Record<string, unknown>): TrackingLivenessRunRow {
  const out: Record<string, unknown> = {
    _id: String(row.id),
    kind: row.kind,
    status: row.status,
    total: Number(row.total),
    completed: Number(row.completed),
    counts: row.counts,
    error_code: row.error_code ?? null,
    started_at: parseIsoDateOrNull(row.started_at),
    finished_at: parseIsoDateOrNull(row.finished_at),
    progressed_at: parseIsoDateOrNull(row.progressed_at),
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    actor_label: row.actor_label,
    country_set: row.country_set,
  };
  const createdAt = parseIsoDateOrNull(row.created_at);
  if (createdAt !== null) out.createdAt = createdAt;
  const updatedAt = parseIsoDateOrNull(row.updated_at);
  if (updatedAt !== null) out.updatedAt = updatedAt;
  return out as unknown as TrackingLivenessRunRow;
}

/**
 * `InvolveTrackingLivenessPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6398 Part 4 PR B).
 * Compiles catalog/run filter and `$set` predicates through strict allowlisted column
 * maps over `offers` and `involve_tracking_liveness_runs`.
 */
export class PostgresInvolveTrackingLivenessAdapter extends InvolveTrackingLivenessPort {
  private readonly logger = new Logger(
    PostgresInvolveTrackingLivenessAdapter.name,
  );
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly runsTable: PgRawSql;
  private readonly onCommand?: (label: string) => void;
  private readonly syncFault?: TrackingLivenessPgSyncFault;
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;

  constructor(
    pool: PgPoolConnection,
    schema?: string,
    options: PostgresInvolveTrackingLivenessOptions = {},
  ) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.offersTable = pgTable('offers', schema);
    this.runsTable = pgTable('involve_tracking_liveness_runs', schema);
    this.onCommand = options.onCommand;
    this.syncFault = options.syncFault;
  }

  startRunIndexSetup(): Promise<void> {
    if (this.indexSetup) return this.indexSetup;
    this.indexSetupError = undefined;
    this.indexSetup = this.db
      .query(pgSql`SELECT 1 FROM ${this.runsTable} LIMIT 1`)
      .then(
        () => undefined,
        (error: unknown) => {
          this.indexSetupError = error;
          this.logger.error(
            `Tracking liveness run index setup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
    return this.indexSetup;
  }

  async ensureRunIndexesOrThrow(): Promise<void> {
    const attempt = this.indexSetup ?? this.startRunIndexSetup();
    try {
      await attempt;
    } catch (error) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw error;
    }
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw this.indexSetupError;
    }
  }

  countCatalogOffers(filter: Record<string, unknown>): Promise<number> {
    if (this.syncFault === 'offer-count-sync') {
      throw new Error('offer count sync down');
    }
    const whereSql = compileFilter(filter, OFFER_COLUMNS, true);
    const label =
      filter.partner_availability === 'unavailable'
        ? 'countCatalogOffers:unavailable'
        : 'countCatalogOffers:total';
    return lazyThenable(async () => {
      this.onCommand?.(label);
      const row = await this.db.queryOne<{ total: string | number }>(
        pgSql`SELECT COUNT(*)::bigint AS total FROM ${this.offersTable} WHERE ${whereSql}`,
      );
      return Number(row?.total ?? 0);
    });
  }

  listHealthPage(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    if (this.syncFault === 'offer-aggregate-sync') {
      throw new Error('offer aggregate sync down');
    }
    const whereSql = compileFilter(filter, OFFER_COLUMNS, true);
    const offset = (page - 1) * limit;
    const selectCols = pgRaw(OFFER_SELECT_SQL);
    return lazyThenable(async () => {
      this.onCommand?.('listHealthPage');
      const rows = await this.db.query<Record<string, unknown>>(
        pgSql`SELECT ${selectCols},
                     CASE tracking_hop_class
                       WHEN 'paused_interstitial' THEN 0
                       WHEN 'identity_remap' THEN 1
                       WHEN 'unknown' THEN 2
                       ELSE CASE
                         WHEN tracking_hop_class IS NULL THEN 3
                         WHEN tracking_hop_class = 'merchant' THEN 4
                         ELSE 5
                       END
                     END AS _hop_rank
              FROM ${this.offersTable}
              WHERE ${whereSql}
              ORDER BY _hop_rank ASC, tracking_hop_probed_at DESC NULLS LAST
              LIMIT ${limit} OFFSET ${offset}`,
      );
      return rows.map((r) => mapOfferRow(r));
    });
  }

  async findOfferById(
    id: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    if (!isValidObjectId(id)) return null;
    const selectCols = pgRaw(OFFER_SELECT_SQL);
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${selectCols} FROM ${this.offersTable} WHERE id = ${String(id)} LIMIT 1`,
    );
    return row ? mapOfferRow(row) : null;
  }

  async findRunById(
    runId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    if (!isValidObjectId(runId)) return null;
    const selectCols = pgRaw(RUN_SELECT_SQL);
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${selectCols} FROM ${this.runsTable} WHERE id = ${String(runId)} LIMIT 1`,
    );
    return row ? mapRunRow(row) : null;
  }

  async patchOfferById(
    offerId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void> {
    await this.offerUpdateOne({ _id: offerId }, { $set });
  }

  async offerUpdateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { session?: unknown },
  ): Promise<OfferUpdateResult> {
    const updateKeys = Object.keys(update);
    if (updateKeys.length !== 1 || updateKeys[0] !== '$set') {
      throw new Error(
        `offerUpdateOne expects a single $set operator, got ${updateKeys.join(', ')}`,
      );
    }
    const $set = update.$set as Record<string, unknown>;
    const setClauses = this.compileOfferSetClauses($set);
    const whereSql = compileFilter(filter, OFFER_COLUMNS, true);
    const executor =
      options?.session &&
      typeof options.session === 'object' &&
      'kind' in options.session
        ? postgresExecutorOf(options.session as TransactionToken)
        : this.db;

    const matched = await executor.queryOne<{ id: string }>(
      pgSql`WITH target AS (
              SELECT id FROM ${this.offersTable}
              WHERE ${whereSql}
              LIMIT 1
            )
            UPDATE ${this.offersTable} o
            SET ${pgJoin(setClauses, ', ')}
            FROM target
            WHERE o.id = target.id
            RETURNING o.id`,
    );
    const count = matched ? 1 : 0;
    return { matchedCount: count, n: count, modifiedCount: count };
  }

  async findOffersForProbe(
    filter: Record<string, unknown>,
    select: string,
  ): Promise<Record<string, unknown>[]> {
    const whereSql = compileFilter(filter, OFFER_COLUMNS, true);
    const selectCols = pgRaw(OFFER_SELECT_SQL);
    const requested = new Set(
      select
        .trim()
        .split(/\s+/)
        .filter((f) => f.length > 0),
    );
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${selectCols} FROM ${this.offersTable} WHERE ${whereSql}`,
    );
    return rows.map((r) => mapOfferRow(r, requested));
  }

  async claimNextQueuedRun(now: Date): Promise<TrackingLivenessRunRow | null> {
    const nowIso = now.toISOString();
    const returningCols = pgRaw(
      [
        'r.id',
        'r.kind',
        'r.status',
        'r.total',
        'r.completed',
        'r.counts',
        'r.error_code',
        utcCol('r.started_at', 'started_at'),
        utcCol('r.finished_at', 'finished_at'),
        utcCol('r.progressed_at', 'progressed_at'),
        'r.actor_type',
        'r.actor_id',
        'r.actor_label',
        'r.country_set',
        utcCol('r.created_at', 'created_at'),
        utcCol('r.updated_at', 'updated_at'),
      ].join(', '),
    );
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`WITH next_run AS (
              SELECT id FROM ${this.runsTable}
              WHERE status = 'queued'
              ORDER BY created_at ASC NULLS LAST
              LIMIT 1
              FOR UPDATE SKIP LOCKED
            )
            UPDATE ${this.runsTable} r
            SET status = 'running',
                started_at = ${nowIso}::timestamptz,
                progressed_at = ${nowIso}::timestamptz,
                updated_at = ${nowIso}::timestamptz
            FROM next_run
            WHERE r.id = next_run.id
            RETURNING ${returningCols}`,
    );
    return row ? mapRunRow(row) : null;
  }

  async patchRunById(
    runId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void> {
    const setClauses = this.compileRunSetClauses($set);
    await this.db.query(
      pgSql`UPDATE ${this.runsTable}
            SET ${pgJoin(setClauses, ', ')}
            WHERE id = ${String(runId)}`,
    );
  }

  async createQueuedRun(
    doc: Record<string, unknown>,
  ): Promise<TrackingLivenessRunRow> {
    const id = randomBytes(12).toString('hex');
    const nowIso = new Date().toISOString();
    const startedAt =
      doc.started_at instanceof Date ? doc.started_at.toISOString() : null;
    const finishedAt =
      doc.finished_at instanceof Date ? doc.finished_at.toISOString() : null;
    const progressedAt =
      doc.progressed_at instanceof Date
        ? doc.progressed_at.toISOString()
        : null;
    const createdAt =
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : nowIso;
    const updatedAt =
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : nowIso;
    const selectCols = pgRaw(RUN_SELECT_SQL);

    try {
      const created = await this.db.queryOne<Record<string, unknown>>(
        pgSql`INSERT INTO ${this.runsTable} (
                id, kind, status, total, completed, counts, error_code,
                started_at, finished_at, progressed_at,
                actor_type, actor_id, actor_label, country_set,
                created_at, updated_at
              )
              VALUES (
                ${id},
                ${String(doc.kind)},
                ${String(doc.status)},
                ${Number(doc.total ?? 0)},
                ${Number(doc.completed ?? 0)},
                ${JSON.stringify(doc.counts ?? {})}::jsonb,
                ${doc.error_code === undefined ? null : (doc.error_code as string | null)},
                ${startedAt}::timestamptz,
                ${finishedAt}::timestamptz,
                ${progressedAt}::timestamptz,
                ${String(doc.actor_type)},
                ${String(doc.actor_id)},
                ${String(doc.actor_label)},
                ${JSON.stringify(doc.country_set ?? 'all')}::jsonb,
                ${createdAt}::timestamptz,
                ${updatedAt}::timestamptz
              )
              RETURNING ${selectCols}`,
      );
      return mapRunRow(created!);
    } catch (error) {
      if (isPgUniqueViolation(error) || isPgErrorCode(error, '23505')) {
        throw new TrackingLivenessInflightJobError(error);
      }
      throw error;
    }
  }

  async findInflightRun(
    kind: InvolveTrackingLivenessRunKind,
  ): Promise<Record<string, unknown> | null> {
    const selectCols = pgRaw(RUN_SELECT_SQL);
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${selectCols}
            FROM ${this.runsTable}
            WHERE kind = ${kind}
              AND status IN ('queued', 'running')
            LIMIT 1`,
    );
    return row ? mapRunRow(row) : null;
  }

  async reapStaleRuns(
    filter: Record<string, unknown>,
    $set: Record<string, unknown>,
  ): Promise<void> {
    const whereSql = compileFilter(filter, RUN_COLUMNS, false);
    const setClauses = this.compileRunSetClauses($set);
    await this.db.query(
      pgSql`UPDATE ${this.runsTable}
            SET ${pgJoin(setClauses, ', ')}
            WHERE ${whereSql}`,
    );
  }

  groupHopClassCounts(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: string | null; count: number }>> {
    if (this.syncFault === 'offer-aggregate-sync') {
      throw new Error('offer aggregate sync down');
    }
    const whereSql = compileFilter(filter, OFFER_COLUMNS, true);
    return lazyThenable(async () => {
      this.onCommand?.('groupHopClassCounts');
      const rows = await this.db.query<{
        tracking_hop_class: string | null;
        count: string | number;
      }>(
        pgSql`SELECT tracking_hop_class, COUNT(*)::int AS count
              FROM ${this.offersTable}
              WHERE ${whereSql}
              GROUP BY tracking_hop_class`,
      );
      return rows.map((r) => ({
        _id: r.tracking_hop_class ?? null,
        count: Number(r.count),
      }));
    });
  }

  findLastSucceededCatalogProbe(): Promise<Record<string, unknown> | null> {
    if (this.syncFault === 'run-findOne-sync') {
      throw new Error('run findOne sync down');
    }
    const finishedCol = pgRaw(utcCol('finished_at'));
    return lazyThenable(async () => {
      this.onCommand?.('findLastSucceededCatalogProbe');
      const row = await this.db.queryOne<{
        id: string;
        finished_at: string | null;
      }>(
        pgSql`SELECT id, ${finishedCol}
              FROM ${this.runsTable}
              WHERE kind = 'catalog_probe'
                AND status = 'succeeded'
              ORDER BY finished_at DESC NULLS LAST
              LIMIT 1`,
      );
      if (!row) return null;
      return {
        _id: row.id,
        ...(row.finished_at !== null
          ? { finished_at: parseIsoDateOrNull(row.finished_at) }
          : { finished_at: null }),
      };
    });
  }

  persistHopFieldsOnly(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void> {
    return this.offerUpdateOne({ _id: offerId }, { $set: hopFields }).then(
      () => undefined,
    );
  }

  tryHideLiveOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerUpdateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
      },
      { $set: { ...hideSet, ...partnerHidden } },
    );
  }

  tryHideNotYetUnavailableOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerUpdateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
        partner_availability: { $ne: 'unavailable' },
      },
      { $set: { ...hideSet, ...partnerHidden } },
    );
  }

  tryHideWhenAutoHideAllowed(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerUpdateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
      },
      { $set: hideSet },
    );
  }

  persistHopFieldsFallback(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void> {
    return this.offerUpdateOne({ _id: offerId }, { $set: hopFields }).then(
      () => undefined,
    );
  }

  private compileOfferSetClauses(
    $set: Record<string, unknown>,
  ): PgSqlFragment[] {
    const clauses: PgSqlFragment[] = [];
    const setNullKeys: string[] = [];
    const clearNullKeys: string[] = [];

    for (const [key, value] of Object.entries($set)) {
      if (value === undefined) continue;
      const def = OFFER_COLUMNS[key];
      if (!def) {
        throw new Error(`Unsupported offer $set field: ${key}`);
      }
      const col = pgRaw(def.col);
      if (value === null) {
        clauses.push(pgSql`${col} = NULL`);
        setNullKeys.push(key);
      } else {
        clauses.push(pgSql`${col} = ${castParam(value, def)}`);
        clearNullKeys.push(key);
      }
      if (key === 'provider_offer_id') {
        clauses.push(
          pgSql`provider_offer_id_kind = ${value === null ? 'null' : 'number'}`,
          pgSql`provider_offer_id_raw = NULL`,
        );
      } else if (key === 'provider_merchant_id') {
        clauses.push(
          pgSql`provider_merchant_id_kind = ${value === null ? 'null' : 'number'}`,
          pgSql`provider_merchant_id_raw = NULL`,
        );
      } else if (key === 'offer_id') {
        clauses.push(
          pgSql`offer_id_kind = ${value === null ? 'null' : 'number'}`,
          pgSql`offer_id_raw = NULL`,
        );
      } else if (key === 'source') {
        clauses.push(
          pgSql`source_kind = ${value === null ? 'null' : 'string'}`,
        );
      } else if (key === 'disabled') {
        clauses.push(pgSql`disabled_text = NULL`);
      }
    }

    if (!('updatedAt' in $set)) {
      clauses.push(
        pgSql`updated_at = ${new Date().toISOString()}::timestamptz`,
      );
      clearNullKeys.push('updatedAt', 'updated_at');
    } else if ($set.updatedAt !== null && $set.updatedAt !== undefined) {
      clearNullKeys.push('updatedAt', 'updated_at');
    }

    const updatedAllKeys = [...clearNullKeys, ...setNullKeys];
    clauses.push(
      pgSql`stored_null_keys = ${offerStoredNullKeysExpr(clearNullKeys, setNullKeys)}`,
      pgSql`extra = ${offerExtraCleanupExpr(
        updatedAllKeys,
        'source' in $set && $set.source !== null && $set.source !== undefined,
      )}`,
    );
    return clauses;
  }

  private compileRunSetClauses($set: Record<string, unknown>): PgSqlFragment[] {
    const clauses: PgSqlFragment[] = [];
    for (const [key, value] of Object.entries($set)) {
      if (value === undefined) continue;
      const def = RUN_COLUMNS[key];
      if (!def) {
        throw new Error(`Unsupported run $set field: ${key}`);
      }
      const col = pgRaw(def.col);
      if (value === null) {
        clauses.push(pgSql`${col} = NULL`);
      } else if (def.type === 'jsonb_array') {
        clauses.push(pgSql`${col} = ${JSON.stringify(value)}::jsonb`);
      } else {
        clauses.push(pgSql`${col} = ${castParam(value, def)}`);
      }
    }
    if (!('updatedAt' in $set)) {
      clauses.push(
        pgSql`updated_at = ${new Date().toISOString()}::timestamptz`,
      );
    }
    return clauses;
  }
}
