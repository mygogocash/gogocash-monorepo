import { Types } from 'mongoose';

import { reverseQuestTaskAdDouble } from 'src/ads/ad-double-reversal';
import type {
  AdDoubleLedgerPort,
  AdDoubleReversalRow,
  AdLedgerRow,
} from 'src/ads/ad-double-ledger.port';
import type { BrandNameLookupPort } from 'src/offer/brand-name-lookup.port';
import {
  loadLinkedBrandNamesFrom,
  type LinkedBrandNames,
} from 'src/offer/customer-offer-names';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';
import { MERGE_FAMILY_LINK_PROJECTION } from 'src/user/merged-account';
import {
  hasMergePointer,
  mergedAccountRefusal,
} from 'src/user/merged-account-lock';

import {
  duplicateKeyWithCode11000,
  newObjectIdHex,
  parseUtcDate,
  toObjectId,
  utcDateOrNullBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';
import { QuestTaskAwardsPort, type AwardTx } from './quest-task-awards.port';

type AwardUpdateResult = {
  acknowledged: true;
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId: unknown;
};

type Row = Record<string, unknown>;

export type PgAwardTable =
  | 'users'
  | 'ingestions'
  | 'progress'
  | 'points'
  | 'contributions'
  | 'conversions'
  | 'quests'
  | 'memberships'
  | 'claims'
  | 'brands'
  | 'offers';

const CUSTOMER_OFFER_FIELDS = [
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_circle',
  'logo_mobile',
  'logo_desktop',
  'disabled',
  'status',
  'brand_id',
] as const;

const IMMUTABLE_PATHS: Partial<Record<PgAwardTable, readonly string[]>> = {
  ingestions: ['source_type', 'source_event_id'],
  progress: [
    'quest_id',
    'task_key',
    'progress_scope_key',
    'beneficiary_user_id',
    'referee_user_id',
    'task_type',
    'config_revision',
  ],
  conversions: [
    'quest_id',
    'task_key',
    'progress_scope_key',
    'conversion_identity',
  ],
};

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function tryHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = (value as { toHexString: () => unknown }).toHexString();
    if (typeof hex === 'string' && OBJECT_ID_HEX.test(hex)) {
      return hex.toLowerCase();
    }
  }
  return null;
}

function castObjectIdHex(value: unknown): string {
  const hex = tryHex(value);
  if (!hex) {
    const err = new Error(
      `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value})`,
    );
    err.name = 'CastError';
    throw err;
  }
  return hex;
}

function sameKey(left: unknown, right: unknown): boolean {
  const lh = tryHex(left);
  const rh = tryHex(right);
  if (lh && rh) return lh === rh;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  return left === right;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((v, idx) => sameValue(v, right[idx]))
    );
  }
  const lh = tryHex(left);
  const rh = tryHex(right);
  if (lh && rh && typeof left === 'object' && typeof right === 'object') {
    return lh === rh;
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const lk = Object.keys(left as Row);
    const rk = Object.keys(right as Row);
    return (
      lk.length === rk.length &&
      lk.every((k) => sameValue((left as Row)[k], (right as Row)[k]))
    );
  }
  return sameKey(left, right);
}

function matchesFilter(row: Row, filter: unknown): boolean {
  if (!filter || typeof filter !== 'object') return true;
  for (const [key, expected] of Object.entries(filter as Row)) {
    if (key === '$or') {
      const branches = expected as unknown[];
      if (!branches.some((branch) => matchesFilter(row, branch))) return false;
      continue;
    }
    if (key === '$and') {
      const branches = expected as unknown[];
      if (!branches.every((branch) => matchesFilter(row, branch))) return false;
      continue;
    }
    const value = row[key];
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date) &&
      typeof (expected as { equals?: unknown }).equals !== 'function' &&
      !Array.isArray(expected)
    ) {
      const ops = expected as Row;
      if ('$eq' in ops && !sameKey(value, ops.$eq)) return false;
      if ('$ne' in ops && sameKey(value, ops.$ne)) return false;
      if (
        '$in' in ops &&
        !(ops.$in as unknown[]).some((item) => sameKey(value, item))
      ) {
        return false;
      }
      if (
        '$gt' in ops &&
        !(
          (value instanceof Date ? value.getTime() : Number(value)) >
          (ops.$gt instanceof Date ? ops.$gt.getTime() : Number(ops.$gt))
        )
      ) {
        return false;
      }
      if ('$gte' in ops) {
        const left = value instanceof Date ? value.getTime() : Number(value);
        const right =
          ops.$gte instanceof Date ? ops.$gte.getTime() : Number(ops.$gte);
        if (!(left >= right)) return false;
      }
      if (
        '$lt' in ops &&
        !(
          (value instanceof Date ? value.getTime() : Number(value)) <
          (ops.$lt instanceof Date ? ops.$lt.getTime() : Number(ops.$lt))
        )
      ) {
        return false;
      }
      if ('$lte' in ops) {
        const left = value instanceof Date ? value.getTime() : Number(value);
        const right =
          ops.$lte instanceof Date ? ops.$lte.getTime() : Number(ops.$lte);
        if (!(left <= right)) return false;
      }
      if ('$exists' in ops && (value !== undefined) !== Boolean(ops.$exists)) {
        return false;
      }
      if (
        '$type' in ops &&
        ops.$type === 'string' &&
        typeof value !== 'string'
      ) {
        return false;
      }
      continue;
    }
    if (expected === null) {
      if (value !== null && value !== undefined) return false;
      continue;
    }
    if (!sameValue(value, expected)) return false;
  }
  return true;
}

function projectRow(row: Row, projection: unknown): Row {
  if (projection == null) return { ...row };
  if (typeof projection === 'string') {
    const keys = projection.split(/\s+/).filter(Boolean);
    const picked: Row = {};
    if (row._id !== undefined) picked._id = row._id;
    for (const key of keys) {
      if (key in row) picked[key] = row[key];
    }
    return picked;
  }
  const spec = projection as Row;
  const include = Object.entries(spec).filter(([, flag]) => flag);
  if (include.length === 0) return { ...row };
  const picked: Row = {};
  const keepId = spec._id !== 0;
  if (keepId && row._id !== undefined) picked._id = row._id;
  for (const [key, flag] of include) {
    if (key === '_id' || !flag) continue;
    if (key in row) picked[key] = row[key];
  }
  return picked;
}

function filterEqualities(filter: unknown): Row {
  const seed: Row = {};
  if (!filter || typeof filter !== 'object') return seed;
  for (const [key, value] of Object.entries(filter as Row)) {
    if (key.startsWith('$')) continue;
    if (
      value &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      typeof (value as { equals?: unknown }).equals !== 'function' &&
      !Array.isArray(value)
    ) {
      continue;
    }
    seed[key] = value;
  }
  return seed;
}

function applyMongoUpdate(
  row: Row,
  update: Row,
  inserting: boolean,
  immutable: readonly string[] = [],
): Row {
  const next: Row = { ...row };
  const set = (update.$set ?? {}) as Row;
  for (const [key, value] of Object.entries(set)) {
    if (!inserting && immutable.includes(key)) continue;
    next[key] = value;
  }
  if (inserting) {
    const onInsert = (update.$setOnInsert ?? {}) as Row;
    for (const [key, value] of Object.entries(onInsert)) {
      next[key] = value;
    }
  }
  const inc = (update.$inc ?? {}) as Row;
  for (const [key, value] of Object.entries(inc)) {
    next[key] = Number(next[key] ?? 0) + Number(value);
  }
  const unset = (update.$unset ?? {}) as Row;
  for (const key of Object.keys(unset)) {
    delete next[key];
  }
  return next;
}

function reviverForJsonValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviverForJsonValues);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const obj = value as Row;
    if (obj.__type === 'ObjectId' && typeof obj.hex === 'string') {
      return toObjectId(obj.hex);
    }
    if (obj.__type === 'Date' && typeof obj.iso === 'string') {
      return new Date(obj.iso);
    }
    const out: Row = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = reviverForJsonValues(v);
    }
    return out;
  }
  return value;
}

function encodeForJsonb(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { __type: 'ObjectId', hex: value.toHexString() };
  }
  if (value instanceof Date) {
    return { __type: 'Date', iso: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeForJsonb);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [k, v] of Object.entries(value as Row)) {
      if (v !== undefined) out[k] = encodeForJsonb(v);
    }
    return out;
  }
  return value;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

function toIdOrRaw(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  const hex = tryHex(v);
  return hex ? toObjectId(hex) : v;
}

function buildExtraAndNulls(
  doc: Row,
  knownKeys: readonly string[],
  nullableKnownKeys: readonly string[],
): { extra: Row | null; nullKeys: string[]; absentKeys: string[] } {
  const knownSet = new Set(knownKeys);
  const extra: Row = {};
  const nullKeys: string[] = [];
  const absentKeys: string[] = [];
  for (const key of nullableKnownKeys) {
    if (key in doc && doc[key] === null) {
      nullKeys.push(key);
    }
  }
  for (const [key, value] of Object.entries(doc)) {
    if (key === '_id' || key === '__v' || knownSet.has(key)) continue;
    if (value === undefined) continue;
    extra[key] = encodeForJsonb(value);
  }
  return {
    extra: Object.keys(extra).length > 0 ? extra : null,
    nullKeys,
    absentKeys,
  };
}

function hydrateExtraAndNulls(
  out: Row,
  rawExtra: unknown,
  storedNullKeys: unknown,
  nullableMap: Record<string, unknown>,
  absentSet?: Set<string>,
): Row {
  const nullSet = new Set<string>(
    Array.isArray(storedNullKeys) ? (storedNullKeys as string[]) : [],
  );
  if (rawExtra && typeof rawExtra === 'object') {
    const e = rawExtra as Row;
    if (Array.isArray(e.__null_keys)) {
      for (const k of e.__null_keys as string[]) nullSet.add(k);
    }
    for (const [k, v] of Object.entries(e)) {
      if (k === '__null_keys' || k === '__absent_keys') continue;
      if (absentSet?.has(k)) continue;
      out[k] = reviverForJsonValues(v);
    }
  }
  for (const [key, value] of Object.entries(nullableMap)) {
    if (absentSet?.has(key)) continue;
    if (value !== null && value !== undefined) {
      out[key] = value;
    } else if (nullSet.has(key)) {
      out[key] = null;
    }
  }
  return out;
}

const ABSENT_MARKER_PREFIX = '__absent__:';

function encodeConversionRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const required = [
    'high_water_event_id',
    'status',
    'active_value',
    'ever_audience_qualified',
  ] as const;
  const absent = required.filter((k) => !(k in doc));
  if ('active_thb_minor' in doc && doc.active_thb_minor === null) {
    absent.push('__null:active_thb_minor' as never);
  }
  let highWaterEventId =
    typeof doc.high_water_event_id === 'string' ? doc.high_water_event_id : '';
  let status = typeof doc.status === 'string' ? doc.status : '';
  if (absent.length > 0) {
    const marker = `${ABSENT_MARKER_PREFIX}${JSON.stringify({
      absent,
      h: doc.high_water_event_id ?? null,
      s: doc.status ?? null,
    })}`;
    if (!('high_water_event_id' in doc)) {
      highWaterEventId = marker;
    } else {
      status = marker;
    }
  }
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'quest_id',
    'task_key',
    'progress_scope_key',
    'conversion_identity',
    'high_water_version',
    'high_water_event_id',
    'status',
    'active_value',
    'active_thb_minor',
    'ever_audience_qualified',
    'created_at',
    'updated_at',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${castObjectIdHex(doc.quest_id)}`,
    pgSql`${String(doc.task_key ?? '')}`,
    pgSql`${String(doc.progress_scope_key ?? '')}`,
    pgSql`${String(doc.conversion_identity ?? '')}`,
    pgSql`${Number(doc.high_water_version ?? 0)}`,
    pgSql`${highWaterEventId}`,
    pgSql`${status}`,
    pgSql`${Number(doc.active_value ?? 0)}::numeric`,
    pgSql`${doc.active_thb_minor !== undefined && doc.active_thb_minor !== null ? Number(doc.active_thb_minor) : null}::numeric`,
    pgSql`${Boolean(doc.ever_audience_qualified ?? false)}`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
  ];
  return { columns, values };
}

function decodeConversionRow(r: Row): Row {
  let highWaterEventId: unknown = r.high_water_event_id;
  let status: unknown = r.status;
  const absent = new Set<string>();
  let explicitNullThb = false;

  for (const candidate of [r.high_water_event_id, r.status]) {
    if (
      typeof candidate === 'string' &&
      candidate.startsWith(ABSENT_MARKER_PREFIX)
    ) {
      const meta = JSON.parse(candidate.slice(ABSENT_MARKER_PREFIX.length)) as {
        absent: string[];
        h: string | null;
        s: string | null;
      };
      for (const item of meta.absent) {
        if (item === '__null:active_thb_minor') {
          explicitNullThb = true;
        } else {
          absent.add(item);
        }
      }
      highWaterEventId = meta.h;
      status = meta.s;
    }
  }

  const out: Row = {
    _id: toObjectId(String(r.id)),
    quest_id: toObjectId(String(r.quest_id)),
    task_key: String(r.task_key),
    progress_scope_key: String(r.progress_scope_key),
    conversion_identity: String(r.conversion_identity),
    high_water_version: Number(r.high_water_version),
  };
  if (!absent.has('high_water_event_id') && highWaterEventId !== null) {
    out.high_water_event_id = highWaterEventId;
  }
  if (!absent.has('status') && status !== null) {
    out.status = status;
  }
  if (!absent.has('active_value')) {
    out.active_value = Number(r.active_value);
  }
  if (r.active_thb_minor !== null && r.active_thb_minor !== undefined) {
    out.active_thb_minor = Number(r.active_thb_minor);
  } else if (explicitNullThb) {
    out.active_thb_minor = null;
  }
  if (!absent.has('ever_audience_qualified')) {
    out.ever_audience_qualified = Boolean(r.ever_audience_qualified);
  }
  const ca = parseUtcDate(r.created_at);
  if (ca) out.createdAt = ca;
  const ua = parseUtcDate(r.updated_at);
  if (ua) out.updatedAt = ua;
  return out;
}

const PROGRESS_NON_NULL_DEFAULTS: Record<string, unknown> = {
  task_key: '',
  progress_scope_key: '',
  task_type: '',
  current_value: 0,
  target_value: 1,
  completed: false,
  active_award: false,
  award_epoch: 0,
  active_awarded_points: 0,
  active_gogopass_bonus_points: 0,
  cap_reached: false,
  config_revision: 0,
};

function encodeProgressRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const knownKeys = [
    'quest_id',
    'task_key',
    'progress_scope_key',
    'beneficiary_user_id',
    'referee_user_id',
    'task_type',
    'current_value',
    'target_value',
    'completed',
    'active_award',
    'award_epoch',
    'active_awarded_points',
    'active_gogopass_bonus_points',
    'cap_reached',
    'cap_reason',
    'config_revision',
    'completed_at',
    'compensated_at',
    'createdAt',
    'updatedAt',
  ];
  const absentKeys: string[] = [];
  for (const key of Object.keys(PROGRESS_NON_NULL_DEFAULTS)) {
    if (!(key in doc)) absentKeys.push(key);
  }
  const nullableKeys = [
    'referee_user_id',
    'cap_reason',
    'completed_at',
    'compensated_at',
  ];
  const { extra, nullKeys } = buildExtraAndNulls(doc, knownKeys, nullableKeys);
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'quest_id',
    'task_key',
    'progress_scope_key',
    'beneficiary_user_id',
    'referee_user_id',
    'task_type',
    'current_value',
    'target_value',
    'completed',
    'active_award',
    'award_epoch',
    'active_awarded_points',
    'active_gogopass_bonus_points',
    'cap_reached',
    'cap_reason',
    'config_revision',
    'completed_at',
    'compensated_at',
    'created_at',
    'updated_at',
    'stored_absent_keys',
    'stored_null_keys',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${castObjectIdHex(doc.quest_id)}`,
    pgSql`${String(doc.task_key ?? PROGRESS_NON_NULL_DEFAULTS.task_key)}`,
    pgSql`${String(doc.progress_scope_key ?? PROGRESS_NON_NULL_DEFAULTS.progress_scope_key)}`,
    pgSql`${castObjectIdHex(doc.beneficiary_user_id)}`,
    pgSql`${doc.referee_user_id !== undefined && doc.referee_user_id !== null ? castObjectIdHex(doc.referee_user_id) : null}`,
    pgSql`${String(doc.task_type ?? PROGRESS_NON_NULL_DEFAULTS.task_type)}`,
    pgSql`${Number(doc.current_value ?? PROGRESS_NON_NULL_DEFAULTS.current_value)}::numeric`,
    pgSql`${Number(doc.target_value ?? PROGRESS_NON_NULL_DEFAULTS.target_value)}::numeric`,
    pgSql`${Boolean(doc.completed ?? PROGRESS_NON_NULL_DEFAULTS.completed)}`,
    pgSql`${Boolean(doc.active_award ?? PROGRESS_NON_NULL_DEFAULTS.active_award)}`,
    pgSql`${Number(doc.award_epoch ?? PROGRESS_NON_NULL_DEFAULTS.award_epoch)}`,
    pgSql`${Number(doc.active_awarded_points ?? PROGRESS_NON_NULL_DEFAULTS.active_awarded_points)}::numeric`,
    pgSql`${Number(doc.active_gogopass_bonus_points ?? PROGRESS_NON_NULL_DEFAULTS.active_gogopass_bonus_points)}::numeric`,
    pgSql`${Boolean(doc.cap_reached ?? PROGRESS_NON_NULL_DEFAULTS.cap_reached)}`,
    pgSql`${doc.cap_reason !== undefined && doc.cap_reason !== null ? String(doc.cap_reason) : null}`,
    pgSql`${Number(doc.config_revision ?? PROGRESS_NON_NULL_DEFAULTS.config_revision)}`,
    utcDateOrNullBind(doc.completed_at as Date | undefined),
    utcDateOrNullBind(doc.compensated_at as Date | undefined),
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
    pgSql`${absentKeys.length > 0 ? absentKeys : null}::text[]`,
    pgSql`${nullKeys.length > 0 ? nullKeys : null}::text[]`,
    pgSql`${extra ? JSON.stringify(extra) : null}::jsonb`,
  ];
  return { columns, values };
}

function decodeProgressRow(r: Row): Row {
  const absent = new Set<string>(
    Array.isArray(r.stored_absent_keys)
      ? (r.stored_absent_keys as string[])
      : [],
  );
  const out: Row = {
    _id: toObjectId(String(r.id)),
    quest_id: toObjectId(String(r.quest_id)),
    beneficiary_user_id: toObjectId(String(r.beneficiary_user_id)),
  };
  const nonNullMap: Record<string, unknown> = {
    task_key: String(r.task_key),
    progress_scope_key: String(r.progress_scope_key),
    task_type: String(r.task_type),
    current_value: Number(r.current_value),
    target_value: Number(r.target_value),
    completed: Boolean(r.completed),
    active_award: Boolean(r.active_award),
    award_epoch: Number(r.award_epoch),
    active_awarded_points: Number(r.active_awarded_points),
    active_gogopass_bonus_points: Number(r.active_gogopass_bonus_points),
    cap_reached: Boolean(r.cap_reached),
    config_revision: Number(r.config_revision),
  };
  for (const [k, v] of Object.entries(nonNullMap)) {
    if (!absent.has(k)) out[k] = v;
  }
  const nullableMap: Record<string, unknown> = {
    referee_user_id: r.referee_user_id
      ? toObjectId(String(r.referee_user_id))
      : null,
    cap_reason: r.cap_reason ?? null,
    completed_at: parseUtcDate(r.completed_at) ?? null,
    compensated_at: parseUtcDate(r.compensated_at) ?? null,
    createdAt: parseUtcDate(r.created_at) ?? null,
    updatedAt: parseUtcDate(r.updated_at) ?? null,
  };
  return hydrateExtraAndNulls(
    out,
    r.extra,
    r.stored_null_keys,
    nullableMap,
    absent,
  );
}

function encodePointRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const knownKeys = [
    'user_id',
    'referral_id',
    'point',
    'conversion_id',
    'type',
    'action',
    'idempotency_key',
    'createdAt',
    'updatedAt',
  ];
  const nullableKeys = ['referral_id', 'conversion_id', 'idempotency_key'];
  const { extra, nullKeys } = buildExtraAndNulls(doc, knownKeys, nullableKeys);
  const userHex = tryHex(doc.user_id);
  const userIdKind = userHex ? 'objectid' : 'string';
  const userIdStr = userHex ?? String(doc.user_id ?? '');
  const refHex =
    doc.referral_id !== undefined && doc.referral_id !== null
      ? tryHex(doc.referral_id)
      : null;
  const refKind =
    doc.referral_id !== undefined && doc.referral_id !== null
      ? refHex
        ? 'objectid'
        : 'string'
      : null;
  const refStr =
    doc.referral_id !== undefined && doc.referral_id !== null
      ? (refHex ?? String(doc.referral_id))
      : null;
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'user_id',
    'user_id_kind',
    'referral_id',
    'referral_id_kind',
    'point',
    'conversion_id',
    'type',
    'action',
    'idempotency_key',
    'created_at',
    'updated_at',
    'stored_null_keys',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${userIdStr}`,
    pgSql`${userIdKind}`,
    pgSql`${refStr}`,
    pgSql`${refKind}`,
    pgSql`${Number(doc.point)}`,
    pgSql`${doc.conversion_id !== undefined && doc.conversion_id !== null ? Number(doc.conversion_id) : null}`,
    pgSql`${String(doc.type)}`,
    pgSql`${String(doc.action)}`,
    pgSql`${doc.idempotency_key !== undefined && doc.idempotency_key !== null ? String(doc.idempotency_key) : null}`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
    pgSql`${nullKeys.length > 0 ? nullKeys : null}::text[]`,
    pgSql`${extra ? JSON.stringify(extra) : null}::jsonb`,
  ];
  return { columns, values };
}

function decodePointRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
    user_id:
      r.user_id_kind === 'objectid' ? toObjectId(String(r.user_id)) : r.user_id,
    point: Number(r.point),
    type: String(r.type),
    action: String(r.action),
  };
  const nullableMap: Record<string, unknown> = {
    referral_id:
      r.referral_id !== null && r.referral_id !== undefined
        ? r.referral_id_kind === 'objectid'
          ? toObjectId(String(r.referral_id))
          : r.referral_id
        : null,
    conversion_id:
      r.conversion_id !== null && r.conversion_id !== undefined
        ? Number(r.conversion_id)
        : null,
    idempotency_key: r.idempotency_key ?? null,
    createdAt: parseUtcDate(r.created_at) ?? null,
    updatedAt: parseUtcDate(r.updated_at) ?? null,
  };
  return hydrateExtraAndNulls(out, r.extra, r.stored_null_keys, nullableMap);
}

function encodeIngestionRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'source_type',
    'source_event_id',
    'status',
    'outcome',
    'error_code',
    'completed_at',
    'created_at',
    'updated_at',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${String(doc.source_type)}`,
    pgSql`${String(doc.source_event_id)}`,
    pgSql`${String(doc.status)}`,
    pgSql`${doc.outcome !== undefined && doc.outcome !== null ? JSON.stringify(encodeForJsonb(doc.outcome)) : null}::jsonb`,
    pgSql`${doc.error_code !== undefined && doc.error_code !== null ? String(doc.error_code) : null}`,
    utcDateOrNullBind(doc.completed_at as Date | undefined),
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
  ];
  return { columns, values };
}

function decodeIngestionRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
    source_type: String(r.source_type),
    source_event_id: String(r.source_event_id),
    status: String(r.status),
  };
  if (r.outcome !== null && r.outcome !== undefined) {
    out.outcome = reviverForJsonValues(r.outcome) as Row;
  }
  if (r.error_code !== null && r.error_code !== undefined) {
    out.error_code = String(r.error_code);
  }
  const compAt = parseUtcDate(r.completed_at);
  if (compAt) out.completed_at = compAt;
  const ca = parseUtcDate(r.created_at);
  if (ca) out.createdAt = ca;
  const ua = parseUtcDate(r.updated_at);
  if (ua) out.updatedAt = ua;
  return out;
}

function encodeQuestRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const knownKeys = [
    'reward_model',
    'publication_status',
    'status',
    'config_revision',
    'campaign_revision',
    'revision_reason',
    'start_date',
    'end_date',
    'tasks',
    'rewards',
    'task_v2_state_frozen_at',
    'task_v2_state_frozen_revision',
    'task_v2_state_frozen_reason',
    'audience_kind',
    'audience_tier_ids',
    'reward_caps_max_awards_per_user',
    'reward_caps_max_referrals_per_user',
    'createdAt',
    'updatedAt',
  ];
  const nullableKeys = [
    'reward_model',
    'publication_status',
    'status',
    'config_revision',
    'campaign_revision',
    'revision_reason',
    'start_date',
    'end_date',
    'tasks',
    'rewards',
    'task_v2_state_frozen_at',
    'task_v2_state_frozen_revision',
    'task_v2_state_frozen_reason',
  ];
  const { extra, nullKeys } = buildExtraAndNulls(doc, knownKeys, nullableKeys);
  const fullExtra: Row = extra ? { ...extra } : {};
  if (nullKeys.length > 0) fullExtra.__null_keys = nullKeys;
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'reward_model',
    'publication_status',
    'status',
    'config_revision',
    'campaign_revision',
    'revision_reason',
    'start_date',
    'end_date',
    'tasks',
    'rewards',
    'task_v2_state_frozen_at',
    'task_v2_state_frozen_revision',
    'task_v2_state_frozen_reason',
    'audience_kind',
    'audience_tier_ids',
    'reward_caps_max_awards_per_user',
    'reward_caps_max_referrals_per_user',
    'created_at',
    'updated_at',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${doc.reward_model !== undefined && doc.reward_model !== null ? String(doc.reward_model) : null}`,
    pgSql`${doc.publication_status !== undefined && doc.publication_status !== null ? String(doc.publication_status) : null}`,
    pgSql`${doc.status !== undefined && doc.status !== null ? String(doc.status) : null}`,
    pgSql`${doc.config_revision !== undefined && doc.config_revision !== null ? Number(doc.config_revision) : null}`,
    pgSql`${doc.campaign_revision !== undefined && doc.campaign_revision !== null ? Number(doc.campaign_revision) : null}`,
    pgSql`${doc.revision_reason !== undefined && doc.revision_reason !== null ? String(doc.revision_reason) : null}`,
    utcDateOrNullBind(doc.start_date as Date | undefined),
    utcDateOrNullBind(doc.end_date as Date | undefined),
    pgSql`${doc.tasks !== undefined && doc.tasks !== null ? JSON.stringify(encodeForJsonb(doc.tasks)) : null}::jsonb`,
    pgSql`${doc.rewards !== undefined && doc.rewards !== null ? JSON.stringify(encodeForJsonb(doc.rewards)) : null}::jsonb`,
    utcDateOrNullBind(doc.task_v2_state_frozen_at as Date | undefined),
    pgSql`${doc.task_v2_state_frozen_revision !== undefined && doc.task_v2_state_frozen_revision !== null ? Number(doc.task_v2_state_frozen_revision) : null}`,
    pgSql`${doc.task_v2_state_frozen_reason !== undefined && doc.task_v2_state_frozen_reason !== null ? String(doc.task_v2_state_frozen_reason) : null}`,
    pgSql`${doc.audience_kind !== undefined && doc.audience_kind !== null ? String(doc.audience_kind) : null}`,
    pgSql`${Array.isArray(doc.audience_tier_ids) ? (doc.audience_tier_ids as unknown[]).map(String) : null}::text[]`,
    pgSql`${doc.reward_caps_max_awards_per_user !== undefined && doc.reward_caps_max_awards_per_user !== null ? Number(doc.reward_caps_max_awards_per_user) : null}`,
    pgSql`${doc.reward_caps_max_referrals_per_user !== undefined && doc.reward_caps_max_referrals_per_user !== null ? Number(doc.reward_caps_max_referrals_per_user) : null}`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
    pgSql`${Object.keys(fullExtra).length > 0 ? JSON.stringify(fullExtra) : null}::jsonb`,
  ];
  return { columns, values };
}

function decodeQuestRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
  };
  const nullableMap: Record<string, unknown> = {
    reward_model: r.reward_model ?? null,
    publication_status: r.publication_status ?? null,
    status: r.status ?? null,
    config_revision:
      r.config_revision !== null && r.config_revision !== undefined
        ? Number(r.config_revision)
        : null,
    campaign_revision:
      r.campaign_revision !== null && r.campaign_revision !== undefined
        ? Number(r.campaign_revision)
        : null,
    revision_reason: r.revision_reason ?? null,
    start_date: parseUtcDate(r.start_date) ?? null,
    end_date: parseUtcDate(r.end_date) ?? null,
    tasks: r.tasks ? reviverForJsonValues(r.tasks) : null,
    rewards: r.rewards ? reviverForJsonValues(r.rewards) : null,
    task_v2_state_frozen_at: parseUtcDate(r.task_v2_state_frozen_at) ?? null,
    task_v2_state_frozen_revision:
      r.task_v2_state_frozen_revision !== null &&
      r.task_v2_state_frozen_revision !== undefined
        ? Number(r.task_v2_state_frozen_revision)
        : null,
    task_v2_state_frozen_reason: r.task_v2_state_frozen_reason ?? null,
    audience_kind: r.audience_kind ?? null,
    audience_tier_ids: r.audience_tier_ids ?? null,
    reward_caps_max_awards_per_user:
      r.reward_caps_max_awards_per_user !== null &&
      r.reward_caps_max_awards_per_user !== undefined
        ? Number(r.reward_caps_max_awards_per_user)
        : null,
    reward_caps_max_referrals_per_user:
      r.reward_caps_max_referrals_per_user !== null &&
      r.reward_caps_max_referrals_per_user !== undefined
        ? Number(r.reward_caps_max_referrals_per_user)
        : null,
    createdAt: parseUtcDate(r.created_at) ?? null,
    updatedAt: parseUtcDate(r.updated_at) ?? null,
  };
  return hydrateExtraAndNulls(out, r.extra, null, nullableMap);
}

function encodeUserRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const knownKeys = [
    'id_firebase',
    'merged_into_user_id',
    'merged_account_ids',
    'quest_task_award_lock_seq',
    'deletion_requested_at',
    'anonymized_at',
    'referred_by',
    'createdAt',
    'updatedAt',
  ];
  const nullableKeys = [
    'merged_into_user_id',
    'quest_task_award_lock_seq',
    'deletion_requested_at',
    'anonymized_at',
    'referred_by',
  ];
  const { extra, nullKeys } = buildExtraAndNulls(doc, knownKeys, nullableKeys);
  const fullExtra: Row = extra ? { ...extra } : {};
  const mergedAccountIds = Array.isArray(doc.merged_account_ids)
    ? (doc.merged_account_ids as unknown[]).map(castObjectIdHex)
    : null;
  if ('merged_account_ids' in doc && doc.merged_account_ids === null) {
    fullExtra.__null_merged_account_ids = true;
  }
  const mergedIntoHex =
    doc.merged_into_user_id !== undefined && doc.merged_into_user_id !== null
      ? tryHex(doc.merged_into_user_id)
      : null;
  const mergedIntoRaw =
    doc.merged_into_user_id !== undefined &&
    doc.merged_into_user_id !== null &&
    !mergedIntoHex
      ? { value: doc.merged_into_user_id }
      : null;
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'id_firebase',
    'merged_into_user_id',
    'merged_into_user_id_raw',
    'merged_account_ids',
    'quest_task_award_lock_seq',
    'deletion_requested_at',
    'anonymized_at',
    'referred_by',
    'created_at',
    'updated_at',
    'stored_null_keys',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${String(doc.id_firebase ?? '')}`,
    pgSql`${mergedIntoHex}`,
    pgSql`${mergedIntoRaw ? JSON.stringify(mergedIntoRaw) : null}::jsonb`,
    pgSql`${mergedAccountIds}::text[]`,
    pgSql`${doc.quest_task_award_lock_seq !== undefined && doc.quest_task_award_lock_seq !== null ? Number(doc.quest_task_award_lock_seq) : null}`,
    utcDateOrNullBind(doc.deletion_requested_at as Date | undefined),
    utcDateOrNullBind(doc.anonymized_at as Date | undefined),
    pgSql`${doc.referred_by !== undefined && doc.referred_by !== null ? String(doc.referred_by) : null}`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
    pgSql`${nullKeys.length > 0 ? nullKeys : null}::text[]`,
    pgSql`${Object.keys(fullExtra).length > 0 ? JSON.stringify(fullExtra) : null}::jsonb`,
  ];
  return { columns, values };
}

function decodeUserRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
  };
  if (r.id_firebase !== undefined && r.id_firebase !== null) {
    out.id_firebase = String(r.id_firebase);
  }
  const nullSet = new Set<string>(
    Array.isArray(r.stored_null_keys) ? (r.stored_null_keys as string[]) : [],
  );
  const mergedIntoVal = nullSet.has('merged_into_user_id')
    ? null
    : r.merged_into_user_id_raw && typeof r.merged_into_user_id_raw === 'object'
      ? (r.merged_into_user_id_raw as Row).value
      : r.merged_into_user_id
        ? toObjectId(String(r.merged_into_user_id))
        : null;
  const extraObj =
    r.extra && typeof r.extra === 'object'
      ? ({ ...(r.extra as Row) } as Row)
      : null;
  const nullMergedIds = Boolean(extraObj?.__null_merged_account_ids);
  if (extraObj) delete extraObj.__null_merged_account_ids;

  const nullableMap: Record<string, unknown> = {
    merged_into_user_id: mergedIntoVal,
    merged_account_ids: Array.isArray(r.merged_account_ids)
      ? (r.merged_account_ids as string[]).map(toObjectId)
      : nullMergedIds
        ? null
        : null,
    quest_task_award_lock_seq:
      r.quest_task_award_lock_seq !== null &&
      r.quest_task_award_lock_seq !== undefined
        ? Number(r.quest_task_award_lock_seq)
        : null,
    deletion_requested_at: parseUtcDate(r.deletion_requested_at) ?? null,
    anonymized_at: parseUtcDate(r.anonymized_at) ?? null,
    referred_by: r.referred_by ?? null,
    createdAt: parseUtcDate(r.created_at) ?? null,
    updatedAt: parseUtcDate(r.updated_at) ?? null,
  };
  const hydrated = hydrateExtraAndNulls(
    out,
    extraObj,
    r.stored_null_keys,
    nullableMap,
  );
  if (Array.isArray(r.merged_account_ids)) {
    hydrated.merged_account_ids = (r.merged_account_ids as string[]).map(
      toObjectId,
    );
  }
  return hydrated;
}

const MEMBERSHIP_KNOWN_NULL_KEYS = new Set([
  'end_date',
  'original_purchase_at',
  'provider_store',
  'will_renew',
]);

function encodeMembershipRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const knownKeys = [
    'user_id',
    'tier_id',
    'status',
    'start_date',
    'end_date',
    'cancelled_at',
    'source',
    'provider_entitlement_id',
    'provider_product_id',
    'provider_environment',
    'last_verified_at',
    'benefits_terminated_at',
    'provider_entitlement_periods',
    'createdAt',
    'updatedAt',
  ];
  const { extra, nullKeys } = buildExtraAndNulls(doc, knownKeys, [
    'end_date',
    'cancelled_at',
    'benefits_terminated_at',
  ]);
  const storedNullKeys = nullKeys.filter((k) =>
    MEMBERSHIP_KNOWN_NULL_KEYS.has(k),
  );
  const extraNullKeys = nullKeys.filter(
    (k) => !MEMBERSHIP_KNOWN_NULL_KEYS.has(k),
  );
  const fullExtra: Row = extra ? { ...extra } : {};
  if (extraNullKeys.length > 0) fullExtra.__null_keys = extraNullKeys;
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'user_id',
    'tier_id',
    'status',
    'start_date',
    'end_date',
    'cancelled_at',
    'source',
    'provider_entitlement_id',
    'provider_product_id',
    'provider_environment',
    'last_verified_at',
    'benefits_terminated_at',
    'provider_entitlement_periods',
    'created_at',
    'updated_at',
    'stored_null_keys',
    'extra',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${doc.user_id !== undefined && doc.user_id !== null ? castObjectIdHex(doc.user_id) : null}`,
    pgSql`${doc.tier_id !== undefined && doc.tier_id !== null ? castObjectIdHex(doc.tier_id) : null}`,
    pgSql`${doc.status !== undefined && doc.status !== null ? String(doc.status) : null}`,
    utcDateOrNullBind(doc.start_date as Date | undefined),
    utcDateOrNullBind(doc.end_date as Date | undefined),
    utcDateOrNullBind(doc.cancelled_at as Date | undefined),
    pgSql`${doc.source !== undefined && doc.source !== null ? String(doc.source) : null}`,
    pgSql`${doc.provider_entitlement_id !== undefined && doc.provider_entitlement_id !== null ? String(doc.provider_entitlement_id) : null}`,
    pgSql`${doc.provider_product_id !== undefined && doc.provider_product_id !== null ? String(doc.provider_product_id) : null}`,
    pgSql`${doc.provider_environment !== undefined && doc.provider_environment !== null ? String(doc.provider_environment) : null}`,
    utcDateOrNullBind(doc.last_verified_at as Date | undefined),
    utcDateOrNullBind(doc.benefits_terminated_at as Date | undefined),
    pgSql`${doc.provider_entitlement_periods !== undefined && doc.provider_entitlement_periods !== null ? JSON.stringify(encodeForJsonb(doc.provider_entitlement_periods)) : null}::jsonb`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
    pgSql`${storedNullKeys.length > 0 ? storedNullKeys : null}::text[]`,
    pgSql`${Object.keys(fullExtra).length > 0 ? JSON.stringify(fullExtra) : null}::jsonb`,
  ];
  return { columns, values };
}

function decodeMembershipRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
  };
  const nullableMap: Record<string, unknown> = {
    user_id: r.user_id ? toObjectId(String(r.user_id)) : null,
    tier_id: r.tier_id ? toObjectId(String(r.tier_id)) : null,
    status: r.status ?? null,
    start_date: parseUtcDate(r.start_date) ?? null,
    end_date: parseUtcDate(r.end_date) ?? null,
    cancelled_at: parseUtcDate(r.cancelled_at) ?? null,
    source: r.source ?? null,
    provider_entitlement_id: r.provider_entitlement_id ?? null,
    provider_product_id: r.provider_product_id ?? null,
    provider_environment: r.provider_environment ?? null,
    last_verified_at: parseUtcDate(r.last_verified_at) ?? null,
    benefits_terminated_at: parseUtcDate(r.benefits_terminated_at) ?? null,
    provider_entitlement_periods: r.provider_entitlement_periods
      ? reviverForJsonValues(r.provider_entitlement_periods)
      : null,
    createdAt: parseUtcDate(r.created_at) ?? null,
    updatedAt: parseUtcDate(r.updated_at) ?? null,
  };
  return hydrateExtraAndNulls(out, r.extra, r.stored_null_keys, nullableMap);
}

function encodeContributionRow(doc: Row): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const id =
    doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
  const columns = [
    'id',
    'quest_id',
    'task_key',
    'progress_scope_key',
    'source_type',
    'source_aggregate_id',
    'source_transition_version',
    'source_event_id',
    'delta_value',
    'original_amount_minor',
    'original_currency',
    'fx_rate_to_thb',
    'fx_as_of',
    'fx_source',
    'normalized_thb_minor',
    'snapshot',
    'created_at',
    'updated_at',
  ];
  const values: PgSqlFragment[] = [
    pgSql`${id}`,
    pgSql`${castObjectIdHex(doc.quest_id)}`,
    pgSql`${String(doc.task_key)}`,
    pgSql`${doc.progress_scope_key !== undefined && doc.progress_scope_key !== null ? String(doc.progress_scope_key) : null}`,
    pgSql`${doc.source_type !== undefined && doc.source_type !== null ? String(doc.source_type) : null}`,
    pgSql`${doc.source_aggregate_id !== undefined && doc.source_aggregate_id !== null ? String(doc.source_aggregate_id) : null}`,
    pgSql`${doc.source_transition_version !== undefined && doc.source_transition_version !== null ? Number(doc.source_transition_version) : null}`,
    pgSql`${doc.source_event_id !== undefined && doc.source_event_id !== null ? String(doc.source_event_id) : null}`,
    pgSql`${Number(doc.delta_value)}::numeric`,
    pgSql`${numOrNull(doc.original_amount_minor)}::numeric`,
    pgSql`${doc.original_currency !== undefined && doc.original_currency !== null ? String(doc.original_currency) : null}`,
    pgSql`${numOrNull(doc.fx_rate_to_thb)}::numeric`,
    utcDateOrNullBind(doc.fx_as_of as Date | undefined),
    pgSql`${doc.fx_source !== undefined && doc.fx_source !== null ? String(doc.fx_source) : null}`,
    pgSql`${numOrNull(doc.normalized_thb_minor)}::numeric`,
    pgSql`${doc.snapshot !== undefined && doc.snapshot !== null ? JSON.stringify(encodeForJsonb(doc.snapshot)) : null}::jsonb`,
    utcDateOrNullBind(doc.createdAt as Date | undefined),
    utcDateOrNullBind(doc.updatedAt as Date | undefined),
  ];
  return { columns, values };
}

function decodeContributionRow(r: Row): Row {
  const out: Row = {
    _id: toObjectId(String(r.id)),
    quest_id: toObjectId(String(r.quest_id)),
    task_key: String(r.task_key),
    progress_scope_key: String(r.progress_scope_key),
    source_type: String(r.source_type),
    source_aggregate_id: String(r.source_aggregate_id),
    source_transition_version: Number(r.source_transition_version),
    source_event_id: String(r.source_event_id),
    delta_value: Number(r.delta_value),
    snapshot: reviverForJsonValues(r.snapshot) as Row,
  };
  if (
    r.original_amount_minor !== null &&
    r.original_amount_minor !== undefined
  ) {
    out.original_amount_minor = Number(r.original_amount_minor);
  }
  if (r.original_currency !== null && r.original_currency !== undefined) {
    out.original_currency = String(r.original_currency);
  }
  if (r.fx_rate_to_thb !== null && r.fx_rate_to_thb !== undefined) {
    out.fx_rate_to_thb = Number(r.fx_rate_to_thb);
  }
  const fxAsOf = parseUtcDate(r.fx_as_of);
  if (fxAsOf) out.fx_as_of = fxAsOf;
  if (r.fx_source !== null && r.fx_source !== undefined) {
    out.fx_source = String(r.fx_source);
  }
  if (r.normalized_thb_minor !== null && r.normalized_thb_minor !== undefined) {
    out.normalized_thb_minor = Number(r.normalized_thb_minor);
  }
  const ca = parseUtcDate(r.created_at);
  if (ca) out.createdAt = ca;
  const ua = parseUtcDate(r.updated_at);
  if (ua) out.updatedAt = ua;
  return out;
}

function encodeAwardSeedRow(
  table: PgAwardTable,
  doc: Row,
): { columns: string[]; values: PgSqlFragment[] } {
  switch (table) {
    case 'ingestions':
      return encodeIngestionRow(doc);
    case 'progress':
      return encodeProgressRow(doc);
    case 'points':
      return encodePointRow(doc);
    case 'conversions':
      return encodeConversionRow(doc);
    case 'contributions':
      return encodeContributionRow(doc);
    case 'quests':
      return encodeQuestRow(doc);
    case 'users':
      return encodeUserRow(doc);
    case 'memberships':
      return encodeMembershipRow(doc);
    case 'claims': {
      const id =
        doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
      return {
        columns: [
          'id',
          'claimant_id',
          'inviter_id',
          'status',
          'decided_by',
          'evidence',
          'created_at',
          'updated_at',
        ],
        values: [
          pgSql`${id}`,
          pgSql`${doc.claimant_id !== undefined && doc.claimant_id !== null ? castObjectIdHex(doc.claimant_id) : null}`,
          pgSql`${castObjectIdHex(doc.inviter_id)}`,
          pgSql`${String(doc.status)}`,
          pgSql`${doc.decided_by !== undefined && doc.decided_by !== null ? String(doc.decided_by) : null}`,
          pgSql`${doc.evidence !== undefined && doc.evidence !== null ? String(doc.evidence) : null}`,
          utcDateOrNullBind(doc.createdAt as Date | undefined),
          utcDateOrNullBind(doc.updatedAt as Date | undefined),
        ],
      };
    }
    case 'brands': {
      const id =
        doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
      return {
        columns: ['id', 'brand_name', 'disabled', 'created_at', 'updated_at'],
        values: [
          pgSql`${id}`,
          pgSql`${doc.brand_name !== undefined && doc.brand_name !== null ? String(doc.brand_name) : null}`,
          pgSql`${doc.disabled !== undefined && doc.disabled !== null ? Boolean(doc.disabled) : null}`,
          utcDateOrNullBind(doc.createdAt as Date | undefined),
          utcDateOrNullBind(doc.updatedAt as Date | undefined),
        ],
      };
    }
    case 'offers': {
      const id =
        doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
      const { extra, nullKeys } = buildExtraAndNulls(
        doc,
        [...CUSTOMER_OFFER_FIELDS, 'source', 'lookup_value'],
        [...CUSTOMER_OFFER_FIELDS],
      );
      const fullExtra: Row = extra ? { ...extra } : {};
      if (nullKeys.length > 0) fullExtra.__null_keys = nullKeys;
      return {
        columns: [
          'id',
          'offer_id',
          'merchant_id',
          'offer_name',
          'offer_name_display',
          'logo',
          'logo_circle',
          'logo_mobile',
          'logo_desktop',
          'disabled',
          'status',
          'brand_id',
          'source',
          'lookup_value',
          'extra',
        ],
        values: [
          pgSql`${id}`,
          pgSql`${doc.offer_id !== undefined && doc.offer_id !== null ? Number(doc.offer_id) : null}`,
          pgSql`${doc.merchant_id !== undefined && doc.merchant_id !== null ? Number(doc.merchant_id) : null}`,
          pgSql`${doc.offer_name !== undefined && doc.offer_name !== null ? String(doc.offer_name) : null}`,
          pgSql`${doc.offer_name_display !== undefined && doc.offer_name_display !== null ? String(doc.offer_name_display) : null}`,
          pgSql`${doc.logo !== undefined && doc.logo !== null ? String(doc.logo) : null}`,
          pgSql`${doc.logo_circle !== undefined && doc.logo_circle !== null ? String(doc.logo_circle) : null}`,
          pgSql`${doc.logo_mobile !== undefined && doc.logo_mobile !== null ? String(doc.logo_mobile) : null}`,
          pgSql`${doc.logo_desktop !== undefined && doc.logo_desktop !== null ? String(doc.logo_desktop) : null}`,
          pgSql`${doc.disabled !== undefined && doc.disabled !== null ? Boolean(doc.disabled) : null}`,
          pgSql`${doc.status !== undefined && doc.status !== null ? String(doc.status) : null}`,
          pgSql`${doc.brand_id !== undefined && doc.brand_id !== null ? castObjectIdHex(doc.brand_id) : null}`,
          pgSql`${doc.source !== undefined && doc.source !== null ? String(doc.source) : null}`,
          pgSql`${doc.lookup_value !== undefined && doc.lookup_value !== null ? String(doc.lookup_value) : null}`,
          pgSql`${Object.keys(fullExtra).length > 0 ? JSON.stringify(fullExtra) : null}::jsonb`,
        ],
      };
    }
  }
}

export function pgTableNameForAwardTable(table: PgAwardTable): string {
  switch (table) {
    case 'users':
      return 'users';
    case 'ingestions':
      return 'quest_event_ingestions';
    case 'progress':
      return 'quest_task_progress';
    case 'points':
      return 'points';
    case 'contributions':
      return 'quest_task_contributions';
    case 'conversions':
      return 'quest_task_conversion_state';
    case 'quests':
      return 'quests';
    case 'memberships':
      return 'memberships';
    case 'claims':
      return 'referralclaims';
    case 'brands':
      return 'brands';
    case 'offers':
      return 'offers';
  }
}

function selectSqlForTable(
  table: PgAwardTable,
  schema?: string,
  forUpdate = false,
): PgSqlFragment {
  const rel = pgTable(pgTableNameForAwardTable(table), schema);
  const lock = forUpdate ? pgRaw('FOR UPDATE') : pgRaw('');
  switch (table) {
    case 'ingestions':
      return pgSql`
        SELECT id, source_type, source_event_id, status, outcome, error_code,
               ${utcIsoSelect('completed_at', 'completed_at')},
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${rel}
        ${lock}
      `;
    case 'progress':
      return pgSql`
        SELECT id, quest_id, task_key, progress_scope_key, beneficiary_user_id,
               referee_user_id, task_type, current_value::text AS current_value,
               target_value::text AS target_value, completed, active_award,
               award_epoch, active_awarded_points::text AS active_awarded_points,
               active_gogopass_bonus_points::text AS active_gogopass_bonus_points,
               cap_reached, cap_reason, config_revision,
               ${utcIsoSelect('completed_at', 'completed_at')},
               ${utcIsoSelect('compensated_at', 'compensated_at')},
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')},
               stored_absent_keys, stored_null_keys, extra
        FROM ${rel}
        ${lock}
      `;
    case 'points':
      return pgSql`
        SELECT id, user_id, user_id_kind, referral_id, referral_id_kind,
               point, conversion_id, type, action, idempotency_key,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')},
               stored_null_keys, extra
        FROM ${rel}
        ${lock}
      `;
    case 'conversions':
      return pgSql`
        SELECT id, quest_id, task_key, progress_scope_key, conversion_identity,
               high_water_version, high_water_event_id, status,
               active_value::text AS active_value,
               active_thb_minor::text AS active_thb_minor,
               ever_audience_qualified,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${rel}
        ${lock}
      `;
    case 'contributions':
      return pgSql`
        SELECT id, quest_id, task_key, progress_scope_key, source_type,
               source_aggregate_id, source_transition_version, source_event_id,
               delta_value::text AS delta_value,
               original_amount_minor::text AS original_amount_minor,
               original_currency, fx_rate_to_thb::text AS fx_rate_to_thb,
               ${utcIsoSelect('fx_as_of', 'fx_as_of')},
               fx_source, normalized_thb_minor::text AS normalized_thb_minor,
               snapshot,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${rel}
        ${lock}
      `;
    case 'quests':
      return pgSql`
        SELECT id, reward_model, publication_status, status, config_revision,
               campaign_revision, revision_reason,
               ${utcIsoSelect('start_date', 'start_date')},
               ${utcIsoSelect('end_date', 'end_date')},
               tasks, rewards,
               ${utcIsoSelect('task_v2_state_frozen_at', 'task_v2_state_frozen_at')},
               task_v2_state_frozen_revision, task_v2_state_frozen_reason,
               audience_kind, audience_tier_ids,
               reward_caps_max_awards_per_user, reward_caps_max_referrals_per_user,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')},
               extra
        FROM ${rel}
        ${lock}
      `;
    case 'users':
      return pgSql`
        SELECT id, id_firebase, merged_into_user_id, merged_into_user_id_raw,
               merged_account_ids, quest_task_award_lock_seq,
               ${utcIsoSelect('deletion_requested_at', 'deletion_requested_at')},
               ${utcIsoSelect('anonymized_at', 'anonymized_at')},
               referred_by,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')},
               stored_null_keys, extra
        FROM ${rel}
        ${lock}
      `;
    case 'memberships':
      return pgSql`
        SELECT id, user_id, tier_id, status,
               ${utcIsoSelect('start_date', 'start_date')},
               ${utcIsoSelect('end_date', 'end_date')},
               ${utcIsoSelect('cancelled_at', 'cancelled_at')},
               source, provider_entitlement_id, provider_product_id,
               provider_environment,
               ${utcIsoSelect('last_verified_at', 'last_verified_at')},
               ${utcIsoSelect('benefits_terminated_at', 'benefits_terminated_at')},
               provider_entitlement_periods,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')},
               stored_null_keys, extra
        FROM ${rel}
        ${lock}
      `;
    case 'claims':
      return pgSql`
        SELECT id, claimant_id, inviter_id, status, decided_by, evidence,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${rel}
        ${lock}
      `;
    case 'brands':
      return pgSql`
        SELECT id, brand_name, disabled,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${rel}
        ${lock}
      `;
    case 'offers':
      return pgSql`
        SELECT id, offer_id::text AS offer_id, offer_id_kind, offer_id_raw,
               merchant_id::text AS merchant_id,
               offer_name, offer_name_display, logo, logo_circle, logo_mobile,
               logo_desktop, disabled, disabled_text, status,
               brand_id, brand_id_kind, brand_id_raw,
               source, lookup_value, stored_null_keys, extra
        FROM ${rel}
        ${lock}
      `;
  }
}

function decodeAwardRow(table: PgAwardTable, raw: Row): Row {
  switch (table) {
    case 'ingestions':
      return decodeIngestionRow(raw);
    case 'progress':
      return decodeProgressRow(raw);
    case 'points':
      return decodePointRow(raw);
    case 'conversions':
      return decodeConversionRow(raw);
    case 'contributions':
      return decodeContributionRow(raw);
    case 'quests':
      return decodeQuestRow(raw);
    case 'users':
      return decodeUserRow(raw);
    case 'memberships':
      return decodeMembershipRow(raw);
    case 'claims': {
      const out: Row = {
        _id: toObjectId(String(raw.id)),
        inviter_id: toObjectId(String(raw.inviter_id)),
        status: String(raw.status),
      };
      if (raw.claimant_id)
        out.claimant_id = toObjectId(String(raw.claimant_id));
      if (raw.decided_by !== null && raw.decided_by !== undefined) {
        out.decided_by = String(raw.decided_by);
      }
      if (raw.evidence !== null && raw.evidence !== undefined) {
        out.evidence = String(raw.evidence);
      }
      return out;
    }
    case 'brands': {
      const out: Row = { _id: toObjectId(String(raw.id)) };
      if (raw.brand_name !== null && raw.brand_name !== undefined) {
        out.brand_name = String(raw.brand_name);
      }
      if (raw.disabled !== null && raw.disabled !== undefined) {
        out.disabled = Boolean(raw.disabled);
      }
      return out;
    }
    case 'offers': {
      const out: Row = { _id: toObjectId(String(raw.id)) };
      const offerIdVal =
        raw.offer_id_kind === 'raw' && raw.offer_id_raw !== undefined
          ? raw.offer_id_raw
          : raw.offer_id !== null
            ? Number(raw.offer_id)
            : null;
      const brandIdVal =
        raw.brand_id_kind === 'raw' && raw.brand_id_raw !== undefined
          ? raw.brand_id_raw
          : raw.brand_id_kind === 'string' &&
              typeof raw.brand_id_raw === 'string'
            ? raw.brand_id_raw
            : raw.brand_id
              ? toObjectId(String(raw.brand_id))
              : null;
      const disabledVal =
        raw.disabled_text !== null && raw.disabled_text !== undefined
          ? raw.disabled_text
          : raw.disabled !== null && raw.disabled !== undefined
            ? Boolean(raw.disabled)
            : null;
      const nullableMap: Record<string, unknown> = {
        offer_id: offerIdVal,
        merchant_id: raw.merchant_id !== null ? Number(raw.merchant_id) : null,
        offer_name: raw.offer_name ?? null,
        offer_name_display: raw.offer_name_display ?? null,
        logo: raw.logo ?? null,
        logo_circle: raw.logo_circle ?? null,
        logo_mobile: raw.logo_mobile ?? null,
        logo_desktop: raw.logo_desktop ?? null,
        disabled: disabledVal,
        status: raw.status ?? null,
        brand_id: brandIdVal,
        source: raw.source ?? null,
        lookup_value: raw.lookup_value ?? null,
      };
      return hydrateExtraAndNulls(
        out,
        raw.extra,
        raw.stored_null_keys ?? null,
        nullableMap,
      );
    }
  }
}

export async function insertAwardRow(
  exec: PgQueryExecutor,
  schema: string | undefined,
  table: PgAwardTable,
  doc: Row,
): Promise<void> {
  const { columns, values } = encodeAwardSeedRow(table, doc);
  const rel = pgTable(pgTableNameForAwardTable(table), schema);
  await exec.execute(pgSql`
    INSERT INTO ${rel} (${pgJoin(
      columns.map((c) => pgSql`${pgRaw(c)}`),
      ', ',
    )})
    VALUES (${pgJoin(values, ', ')})
  `);
}

async function replaceAwardRowById(
  exec: PgQueryExecutor,
  schema: string | undefined,
  table: PgAwardTable,
  idHex: string,
  doc: Row,
): Promise<void> {
  const { columns, values } = encodeAwardSeedRow(table, {
    ...doc,
    _id: idHex,
  });
  const assignments = columns
    .filter((col) => col !== 'id')
    .map((col, idx) => {
      const valIdx = columns.indexOf(col);
      void idx;
      return pgSql`${pgRaw(col)} = ${values[valIdx]}`;
    });
  const rel = pgTable(pgTableNameForAwardTable(table), schema);
  await exec.execute(pgSql`
    UPDATE ${rel}
    SET ${pgJoin(assignments, ', ')}
    WHERE id = ${idHex}
  `);
}

export async function readAllAwardRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  table: PgAwardTable,
): Promise<Row[]> {
  const rows = await exec.query<Row>(selectSqlForTable(table, schema));
  return rows.map((r) => decodeAwardRow(table, r));
}

function handleInsertConflict(tx: AwardTx, error: unknown): never {
  if (isPostgresUniqueViolation(error)) {
    if (tx) throw error;
    throw duplicateKeyWithCode11000(error);
  }
  throw error;
}

/**
 * `QuestTaskAwardsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, Wave 3E).
 */
export class PostgresQuestTaskAwardsAdapter extends QuestTaskAwardsPort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private exec(tx: AwardTx): PgQueryExecutor {
    return tx ? postgresExecutorOf(tx) : toPgExecutor(this.pool);
  }

  private async queryTable(
    table: PgAwardTable,
    tx: AwardTx,
    forUpdate = false,
  ): Promise<Row[]> {
    const rows = await this.exec(tx).query<Row>(
      selectSqlForTable(table, this.schema, forUpdate),
    );
    return rows.map((r) => decodeAwardRow(table, r));
  }

  private async updateOneTable(
    table: PgAwardTable,
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ): Promise<AwardUpdateResult> {
    const exec = this.exec(tx);
    const lockRows = tx !== null && tx !== undefined;
    const rows = await this.queryTable(table, tx, lockRows);
    const before = rows.find((r) => matchesFilter(r, filter));
    if (before) {
      const after = applyMongoUpdate(
        before,
        (update ?? {}) as Row,
        false,
        IMMUTABLE_PATHS[table] ?? [],
      );
      const idHex = castObjectIdHex(before._id);
      const changed = !sameValue(before, after);
      if (changed) {
        try {
          await replaceAwardRowById(exec, this.schema, table, idHex, after);
        } catch (error) {
          handleInsertConflict(tx, error);
        }
      }
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: changed ? 1 : 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    if (!upsert) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const insertedId = newObjectIdHex();
    const seed = applyMongoUpdate(
      filterEqualities(filter),
      (update ?? {}) as Row,
      true,
    );
    const inserted: Row =
      seed._id === undefined ? { _id: toObjectId(insertedId), ...seed } : seed;
    try {
      await insertAwardRow(exec, this.schema, table, inserted);
    } catch (error) {
      handleInsertConflict(tx, error);
    }
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedId: toIdOrRaw(inserted._id),
    };
  }

  async ingestionFindOne(filter: unknown, tx: AwardTx): Promise<unknown> {
    const rows = await this.queryTable('ingestions', tx);
    return rows.find((r) => matchesFilter(r, filter)) ?? null;
  }

  async ingestionCreate(
    doc: Record<string, unknown>,
    tx: AwardTx,
  ): Promise<void> {
    const id =
      doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
    const row: Row = { _id: toObjectId(id), ...doc };
    try {
      await insertAwardRow(this.exec(tx), this.schema, 'ingestions', row);
    } catch (error) {
      handleInsertConflict(tx, error);
    }
  }

  async ingestionUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<void> {
    await this.updateOneTable('ingestions', filter, update, tx, false);
  }

  async questLeanById(id: unknown): Promise<unknown> {
    const hex = castObjectIdHex(id);
    const rows = await this.exec(null).query<Row>(pgSql`
      ${selectSqlForTable('quests', this.schema)}
      WHERE id = ${hex}
    `);
    return rows[0] ? decodeQuestRow(rows[0]) : null;
  }

  async questFind(filter: unknown, tx: AwardTx): Promise<unknown[]> {
    const rows = await this.queryTable('quests', tx);
    return rows.filter((r) => matchesFilter(r, filter));
  }

  async questFindById(id: unknown, tx: AwardTx): Promise<unknown> {
    const hex = castObjectIdHex(id);
    const rows = await this.exec(tx).query<Row>(pgSql`
      ${selectSqlForTable('quests', this.schema)}
      WHERE id = ${hex}
    `);
    return rows[0] ? decodeQuestRow(rows[0]) : null;
  }

  async questUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<AwardUpdateResult> {
    return this.updateOneTable('quests', filter, update, tx, false);
  }

  async customerQuests(filter: unknown): Promise<unknown[]> {
    const matched = (await this.queryTable('quests', null))
      .filter((r) => matchesFilter(r, filter))
      .sort((a, b) => {
        const ta = a.start_date instanceof Date ? a.start_date.getTime() : 0;
        const tb = b.start_date instanceof Date ? b.start_date.getTime() : 0;
        return ta - tb;
      });
    const offerIds = new Set<string>();
    for (const quest of matched) {
      if (!Array.isArray(quest.tasks)) continue;
      for (const task of quest.tasks as Row[]) {
        const hex = tryHex(task?.offer);
        if (hex) offerIds.add(hex);
      }
    }
    const offersById = new Map<string, Row>();
    if (offerIds.size > 0) {
      const idList = [...offerIds];
      const offerRows = await this.exec(null).query<Row>(pgSql`
        SELECT id, offer_id::text AS offer_id, offer_id_kind, offer_id_raw,
               merchant_id::text AS merchant_id,
               offer_name, offer_name_display, logo, logo_circle, logo_mobile,
               logo_desktop, disabled, disabled_text, status,
               brand_id, brand_id_kind, brand_id_raw,
               source, lookup_value, stored_null_keys, extra
        FROM ${pgTable('offers', this.schema)}
        WHERE id = ANY(${idList}::text[])
      `);
      for (const rawOffer of offerRows) {
        const decoded = decodeAwardRow('offers', rawOffer);
        const projected: Row = { _id: decoded._id };
        for (const field of CUSTOMER_OFFER_FIELDS) {
          if (field in decoded) projected[field] = decoded[field];
        }
        offersById.set(String(rawOffer.id), projected);
      }
    }
    return matched.map((quest) => {
      if (!Array.isArray(quest.tasks)) return quest;
      return {
        ...quest,
        tasks: (quest.tasks as Row[]).map((task) => {
          const hex = tryHex(task?.offer);
          if (!hex) return task;
          return { ...task, offer: offersById.get(hex) ?? null };
        }),
      };
    });
  }

  async progressFind(filter: unknown): Promise<unknown[]> {
    const rows = await this.queryTable('progress', null);
    return rows.filter((r) => matchesFilter(r, filter));
  }

  async progressFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown> {
    const rows = await this.queryTable('progress', tx);
    const found = rows.find((r) => matchesFilter(r, filter));
    return found ? projectRow(found, projection) : null;
  }

  async progressFindLean(filter: unknown): Promise<unknown[]> {
    const rows = await this.queryTable('progress', null);
    return rows.filter((r) => matchesFilter(r, filter));
  }

  async progressCount(filter: unknown, tx: AwardTx): Promise<number> {
    const rows = await this.queryTable('progress', tx);
    return rows.filter((r) => matchesFilter(r, filter)).length;
  }

  async progressDistinct(
    field: string,
    filter: unknown,
    tx: AwardTx,
  ): Promise<unknown[]> {
    const rows = await this.queryTable('progress', tx);
    const values: unknown[] = [];
    for (const row of rows) {
      if (!matchesFilter(row, filter)) continue;
      if (!(field in row)) continue;
      const value = row[field];
      if (!values.some((seen) => sameKey(seen, value))) {
        values.push(value);
      }
    }
    return values;
  }

  async progressUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert = false,
  ): Promise<AwardUpdateResult> {
    return this.updateOneTable('progress', filter, update, tx, upsert);
  }

  async membershipFindOne(
    filter: unknown,
    tx: AwardTx,
    absent: 'empty' | 'undefined',
  ): Promise<unknown> {
    void absent;
    const rows = await this.queryTable('memberships', tx);
    return rows.find((r) => matchesFilter(r, filter)) ?? null;
  }

  async userFindById(
    id: unknown,
    projection: unknown,
    tx: AwardTx,
    lean: boolean,
  ): Promise<unknown> {
    void lean;
    const hex = castObjectIdHex(id);
    const rows = await this.exec(tx).query<Row>(pgSql`
      ${selectSqlForTable('users', this.schema)}
      WHERE id = ${hex}
    `);
    const row = rows[0] ? decodeUserRow(rows[0]) : null;
    return row ? projectRow(row, projection) : null;
  }

  async userFindLean(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown[]> {
    const rows = await this.queryTable('users', tx);
    return rows
      .filter((r) => matchesFilter(r, filter))
      .map((r) => projectRow(r, projection));
  }

  async userUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<AwardUpdateResult> {
    const f = (filter ?? {}) as Row;
    const u = (update ?? {}) as Row;
    const inc = u.$inc as Row | undefined;
    // Fast atomic SQL UPDATE for per-member lock serialization (no read-before-write race).
    if (
      inc &&
      !u.$set &&
      !u.$unset &&
      !u.$setOnInsert &&
      Object.keys(inc).length === 1 &&
      'quest_task_award_lock_seq' in inc &&
      f._id !== undefined &&
      Object.keys(f).every((k) => k === '_id' || k === 'merged_into_user_id') &&
      f.merged_into_user_id === null
    ) {
      const idHex = castObjectIdHex(f._id);
      const delta = Number(inc.quest_task_award_lock_seq);
      const updated = await this.exec(tx).query<Row>(pgSql`
        UPDATE ${pgTable('users', this.schema)}
        SET quest_task_award_lock_seq = COALESCE(quest_task_award_lock_seq, 0) + ${delta},
            updated_at = NOW(),
            stored_null_keys = CASE
              WHEN stored_null_keys IS NULL THEN NULL
              ELSE NULLIF(
                array_remove(
                  array_remove(
                    array_remove(stored_null_keys, 'quest_task_award_lock_seq'),
                    'updatedAt'
                  ),
                  'updated_at'
                ),
                '{}'::text[]
              )
            END,
            extra = CASE
              WHEN extra IS NULL THEN NULL
              WHEN extra ? '__null_keys' THEN NULLIF(
                jsonb_set(
                  extra - 'quest_task_award_lock_seq' - 'updatedAt' - 'updated_at',
                  '{__null_keys}',
                  COALESCE(
                    (
                      SELECT jsonb_agg(k)
                      FROM jsonb_array_elements_text(extra->'__null_keys') k
                      WHERE k NOT IN ('quest_task_award_lock_seq', 'updatedAt', 'updated_at')
                    ),
                    '[]'::jsonb
                  )
                ),
                '{}'::jsonb
              )
              ELSE NULLIF(
                extra - 'quest_task_award_lock_seq' - 'updatedAt' - 'updated_at',
                '{}'::jsonb
              )
            END
        WHERE id = ${idHex}
          AND merged_into_user_id IS NULL
          AND merged_into_user_id_raw IS NULL
        RETURNING id
      `);
      return {
        acknowledged: true,
        matchedCount: updated.length,
        modifiedCount: updated.length,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    return this.updateOneTable('users', filter, update, tx, false);
  }

  async refuseMerged(userId: Types.ObjectId, tx: AwardTx): Promise<void> {
    const hex = castObjectIdHex(userId);
    const rows = await this.exec(tx).query<Row>(pgSql`
      SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys, extra
      FROM ${pgTable('users', this.schema)}
      WHERE id = ${hex}
    `);
    if (!rows[0]) return;
    const row = decodeUserRow(rows[0]);
    if (hasMergePointer(row as { merged_into_user_id?: unknown })) {
      throw mergedAccountRefusal();
    }
  }

  mergeLinkLoader(tx: AwardTx) {
    return async (id: Types.ObjectId) => {
      const hex = castObjectIdHex(id);
      const rows = await this.exec(tx).query<Row>(pgSql`
        SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys, extra
        FROM ${pgTable('users', this.schema)}
        WHERE id = ${hex}
      `);
      if (!rows[0]) return null;
      return projectRow(decodeUserRow(rows[0]), MERGE_FAMILY_LINK_PROJECTION);
    };
  }

  async conversionFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown> {
    const rows = await this.queryTable('conversions', tx);
    const found = rows.find((r) => matchesFilter(r, filter));
    return found ? projectRow(found, projection) : null;
  }

  async conversionCount(filter: unknown, tx: AwardTx): Promise<number> {
    const rows = await this.queryTable('conversions', tx);
    return rows.filter((r) => matchesFilter(r, filter)).length;
  }

  async conversionUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert = false,
  ): Promise<AwardUpdateResult> {
    return this.updateOneTable('conversions', filter, update, tx, upsert);
  }

  async contributionFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown> {
    const rows = await this.queryTable('contributions', tx);
    const found = rows.find((r) => matchesFilter(r, filter));
    return found ? projectRow(found, projection) : null;
  }

  async contributionCreate(
    doc: Record<string, unknown>,
    tx: AwardTx,
  ): Promise<void> {
    const id =
      doc._id !== undefined ? castObjectIdHex(doc._id) : newObjectIdHex();
    const row: Row = { _id: toObjectId(id), ...doc };
    try {
      await insertAwardRow(this.exec(tx), this.schema, 'contributions', row);
    } catch (error) {
      handleInsertConflict(tx, error);
    }
  }

  async pointFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown> {
    const rows = await this.queryTable('points', tx);
    const found = rows.find((r) => matchesFilter(r, filter));
    return found ? projectRow(found, projection) : null;
  }

  async pointUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert = false,
  ): Promise<AwardUpdateResult> {
    return this.updateOneTable('points', filter, update, tx, upsert);
  }

  async reverseAdDouble(awardIdentity: string, tx: AwardTx): Promise<void> {
    const ledger: Pick<AdDoubleLedgerPort, 'entryByKey' | 'insertReversal'> = {
      entryByKey: async (key, entryTx) => {
        const filter = pointLedgerKeyFilter(key);
        const rows = await this.queryTable('points', entryTx);
        const found = rows.find((r) => matchesFilter(r, filter));
        if (!found) return null;
        return {
          _id: found._id as Types.ObjectId,
          user_id: found.user_id as Types.ObjectId,
          ...(found.conversion_id !== undefined
            ? { conversion_id: Number(found.conversion_id) }
            : {}),
          point: Number(found.point),
          type: String(found.type),
          action: String(found.action),
          idempotency_key: String(found.idempotency_key),
        } as AdLedgerRow;
      },
      insertReversal: async (row: AdDoubleReversalRow, insertTx) => {
        const filter = pointLedgerKeyFilter(row.idempotency_key);
        const exec = this.exec(insertTx);
        const lock = insertTx !== null && insertTx !== undefined;
        const rows = await this.queryTable('points', insertTx, lock);
        if (rows.some((r) => matchesFilter(r, filter))) {
          return 'exists';
        }
        try {
          await insertAwardRow(exec, this.schema, 'points', {
            user_id: row.user_id,
            conversion_id: row.conversion_id,
            point: row.point,
            type: row.type,
            action: row.action,
            idempotency_key: row.idempotency_key,
          });
          return 'created';
        } catch (error) {
          if (insertTx || !isPostgresUniqueViolation(error)) throw error;
          return 'exists';
        }
      },
    };
    await reverseQuestTaskAdDouble({
      ledger,
      awardIdentity,
      tx: tx ?? null,
    });
  }

  async approvedClaims(
    friendId: unknown,
    tx: AwardTx,
  ): Promise<Array<Record<string, unknown>>> {
    const hex = castObjectIdHex(friendId);
    const rows = await this.exec(tx).query<Row>(pgSql`
      SELECT id, inviter_id, status, decided_by, evidence
      FROM ${pgTable('referralclaims', this.schema)}
      WHERE claimant_id = ${hex}
        AND status = 'approved'
    `);
    return rows.map((r) =>
      projectRow(
        decodeAwardRow('claims', r),
        'decided_by evidence inviter_id status',
      ),
    );
  }

  async brandNames(offers: unknown[]): Promise<LinkedBrandNames> {
    const pool = this.pool;
    const schema = this.schema;
    const lookup = {
      findEnabledBrandNames: async (ids: readonly string[]) => {
        if (ids.length === 0) return [];
        const idList = [...ids].map((id) => castObjectIdHex(id));
        const rows = await toPgExecutor(pool).query<{
          id: string;
          brand_name: string | null;
        }>(pgSql`
          SELECT id, brand_name
          FROM ${pgTable('brands', schema)}
          WHERE id = ANY(${idList}::text[])
            AND disabled IS NOT TRUE
        `);
        return rows.map((row) => ({
          id: row.id,
          brand_name: row.brand_name ?? undefined,
        }));
      },
    } as unknown as BrandNameLookupPort;
    return loadLinkedBrandNamesFrom(lookup, offers as never);
  }
}
