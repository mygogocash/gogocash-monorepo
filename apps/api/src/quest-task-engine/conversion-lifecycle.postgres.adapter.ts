import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  isPgUniqueViolation,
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
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  type ConversionQuarantineRow,
  ConversionLifecyclePort,
  type JournalProjectionTarget,
  type LegacyConversionKey,
  type LegacyConversionRow,
  type LegacyReadState,
  type LegacyUpdateConditions,
  type MerchantOrderClaimRow,
} from './conversion-lifecycle.port';
import { type MerchantOrderIdentity } from './merchant-order-claim';
import {
  newObjectIdHex,
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcDateOrNullBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

type ColumnKind =
  | 'string'
  | 'bigint'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'objectid'
  | 'string_array'
  | 'jsonb';

type FieldDef = {
  readonly schemaKey: string;
  readonly col: string;
  readonly kind: ColumnKind;
  readonly hasKindCompanion?: boolean;
  readonly hasRawCompanion?: boolean;
  readonly hasIsNullCompanion?: boolean;
  readonly notNullDefault?: unknown;
  readonly defaultValue?: unknown;
};

const CONVERSION_FIELDS: readonly FieldDef[] = [
  {
    schemaKey: 'conversion_id',
    col: 'conversion_id',
    kind: 'bigint',
    hasKindCompanion: true,
    hasRawCompanion: true,
    notNullDefault: 0,
  },
  {
    schemaKey: 'provider_conversion_id',
    col: 'provider_conversion_id',
    kind: 'string',
  },
  {
    schemaKey: 'provider_account',
    col: 'provider_account',
    kind: 'string',
    defaultValue: 'default',
  },
  {
    schemaKey: 'offer_id',
    col: 'offer_id',
    kind: 'bigint',
    hasRawCompanion: true,
    notNullDefault: 0,
  },
  { schemaKey: 'catalog_offer_id', col: 'catalog_offer_id', kind: 'bigint' },
  {
    schemaKey: 'catalog_offer_source',
    col: 'catalog_offer_source',
    kind: 'string',
  },
  { schemaKey: 'catalog_max_cap', col: 'catalog_max_cap', kind: 'decimal' },
  { schemaKey: 'catalog_currency', col: 'catalog_currency', kind: 'string' },
  {
    schemaKey: 'catalog_policy_version',
    col: 'catalog_policy_version',
    kind: 'integer',
  },
  {
    schemaKey: 'offer_name',
    col: 'offer_name',
    kind: 'string',
    notNullDefault: '',
  },
  { schemaKey: 'market', col: 'market', kind: 'string' },
  {
    schemaKey: 'merchant_id',
    col: 'merchant_id',
    kind: 'bigint',
    hasRawCompanion: true,
    notNullDefault: 0,
  },
  {
    schemaKey: 'source',
    col: 'source',
    kind: 'string',
    defaultValue: 'involve',
  },
  { schemaKey: 'network_account', col: 'network_account', kind: 'string' },
  { schemaKey: 'aff_sub1', col: 'aff_sub1', kind: 'string' },
  { schemaKey: 'aff_sub2', col: 'aff_sub2', kind: 'string' },
  { schemaKey: 'aff_sub3', col: 'aff_sub3', kind: 'string' },
  { schemaKey: 'aff_sub4', col: 'aff_sub4', kind: 'string' },
  { schemaKey: 'aff_sub5', col: 'aff_sub5', kind: 'string' },
  {
    schemaKey: 'tap_id',
    col: 'tap_id',
    kind: 'objectid',
    hasRawCompanion: true,
  },
  { schemaKey: 'tap_occurred_at', col: 'tap_occurred_at', kind: 'date' },
  { schemaKey: 'tap_partner', col: 'tap_partner', kind: 'string' },
  { schemaKey: 'tap_flow', col: 'tap_flow', kind: 'string' },
  {
    schemaKey: 'tap_client_platform',
    col: 'tap_client_platform',
    kind: 'string',
  },
  {
    schemaKey: 'tap_client_version',
    col: 'tap_client_version',
    kind: 'string',
  },
  {
    schemaKey: 'user_id',
    col: 'user_id',
    kind: 'objectid',
    hasKindCompanion: true,
    hasRawCompanion: true,
  },
  {
    schemaKey: 'merged_from_user_id',
    col: 'merged_from_user_id',
    kind: 'objectid',
  },
  {
    schemaKey: 'attribution_source',
    col: 'attribution_source',
    kind: 'string',
  },
  {
    schemaKey: 'activation_event_id',
    col: 'activation_event_id',
    kind: 'objectid',
    hasKindCompanion: true,
    hasRawCompanion: true,
  },
  { schemaKey: 'adv_sub1', col: 'adv_sub1', kind: 'string' },
  { schemaKey: 'adv_sub2', col: 'adv_sub2', kind: 'string' },
  { schemaKey: 'adv_sub3', col: 'adv_sub3', kind: 'string' },
  { schemaKey: 'adv_sub4', col: 'adv_sub4', kind: 'string' },
  { schemaKey: 'adv_sub5', col: 'adv_sub5', kind: 'string' },
  {
    schemaKey: 'order_number_keys',
    col: 'order_number_keys',
    kind: 'string_array',
  },
  { schemaKey: 'provider_shop_id', col: 'provider_shop_id', kind: 'string' },
  {
    schemaKey: 'provider_shop_type',
    col: 'provider_shop_type',
    kind: 'string',
  },
  {
    schemaKey: 'provider_same_shop',
    col: 'provider_same_shop',
    kind: 'boolean',
  },
  {
    schemaKey: 'conversion_status',
    col: 'conversion_status',
    kind: 'string',
    hasRawCompanion: true,
    notNullDefault: '',
  },
  { schemaKey: 'partner_status', col: 'partner_status', kind: 'string' },
  { schemaKey: 'partner_paid_at', col: 'partner_paid_at', kind: 'date' },
  {
    schemaKey: 'partner_approved_at',
    col: 'partner_approved_at',
    kind: 'date',
  },
  {
    schemaKey: 'partner_reversal_open_at',
    col: 'partner_reversal_open_at',
    kind: 'date',
  },
  {
    schemaKey: 'partner_reversal_count',
    col: 'partner_reversal_count',
    kind: 'integer',
  },
  {
    schemaKey: 'datetime_conversion',
    col: 'datetime_conversion',
    kind: 'date',
    hasKindCompanion: true,
    hasRawCompanion: true,
    notNullDefault: new Date(0),
  },
  {
    schemaKey: 'upsize_window_matched',
    col: 'upsize_window_matched',
    kind: 'boolean',
  },
  {
    schemaKey: 'upsize_max_cap_snapshot',
    col: 'upsize_max_cap_snapshot',
    kind: 'decimal',
  },
  { schemaKey: 'upsize_snapshot_at', col: 'upsize_snapshot_at', kind: 'date' },
  { schemaKey: 'terms_fee_percent', col: 'terms_fee_percent', kind: 'decimal' },
  { schemaKey: 'terms_max_cap', col: 'terms_max_cap', kind: 'decimal' },
  { schemaKey: 'terms_member_rate', col: 'terms_member_rate', kind: 'decimal' },
  { schemaKey: 'terms_snapshot_at', col: 'terms_snapshot_at', kind: 'date' },
  {
    schemaKey: 'locked_cashback',
    col: 'locked_cashback',
    kind: 'decimal',
    hasKindCompanion: true,
    hasRawCompanion: true,
  },
  { schemaKey: 'locked_payout', col: 'locked_payout', kind: 'decimal' },
  { schemaKey: 'locked_at', col: 'locked_at', kind: 'date' },
  { schemaKey: 'affiliate_remarks', col: 'affiliate_remarks', kind: 'string' },
  {
    schemaKey: 'rejection_reason_type',
    col: 'rejection_reason_type',
    kind: 'string',
  },
  {
    schemaKey: 'currency',
    col: 'currency',
    kind: 'string',
    notNullDefault: 'THB',
    defaultValue: 'THB',
  },
  {
    schemaKey: 'sale_amount',
    col: 'sale_amount',
    kind: 'decimal',
    hasKindCompanion: true,
    hasRawCompanion: true,
    notNullDefault: 0,
  },
  {
    schemaKey: 'payout',
    col: 'payout',
    kind: 'decimal',
    hasKindCompanion: true,
    hasRawCompanion: true,
    notNullDefault: 0,
  },
  {
    schemaKey: 'base_payout',
    col: 'base_payout',
    kind: 'decimal',
    defaultValue: 0,
  },
  {
    schemaKey: 'bonus_payout',
    col: 'bonus_payout',
    kind: 'decimal',
    defaultValue: 0,
  },
  { schemaKey: 'original_currency', col: 'original_currency', kind: 'string' },
  {
    schemaKey: 'original_sale_amount',
    col: 'original_sale_amount',
    kind: 'decimal',
  },
  { schemaKey: 'original_payout', col: 'original_payout', kind: 'decimal' },
  {
    schemaKey: 'original_base_payout',
    col: 'original_base_payout',
    kind: 'decimal',
  },
  {
    schemaKey: 'original_bonus_payout',
    col: 'original_bonus_payout',
    kind: 'decimal',
  },
  { schemaKey: 'ingest_fx_rate', col: 'ingest_fx_rate', kind: 'decimal' },
  { schemaKey: 'ingest_fx_at', col: 'ingest_fx_at', kind: 'date' },
  { schemaKey: 'ingest_fx_pending', col: 'ingest_fx_pending', kind: 'boolean' },
  { schemaKey: 'ingest_fx_source', col: 'ingest_fx_source', kind: 'string' },
  { schemaKey: 'ingest_fx_bot_day', col: 'ingest_fx_bot_day', kind: 'string' },
  {
    schemaKey: 'ingest_fx_last_good',
    col: 'ingest_fx_last_good',
    kind: 'boolean',
  },
  { schemaKey: 'raw', col: 'raw', kind: 'jsonb' },
  {
    schemaKey: 'add_point',
    col: 'add_point',
    kind: 'boolean',
    hasRawCompanion: true,
  },
  {
    schemaKey: 'flagged',
    col: 'flagged',
    kind: 'boolean',
    defaultValue: false,
  },
  { schemaKey: 'flag_reason', col: 'flag_reason', kind: 'string' },
  { schemaKey: 'admin_flag_reason', col: 'admin_flag_reason', kind: 'string' },
  { schemaKey: 'flag_source', col: 'flag_source', kind: 'string' },
  {
    schemaKey: 'admin_flag_reason_flagged',
    col: 'admin_flag_reason_flagged',
    kind: 'boolean',
  },
  { schemaKey: 'hold_release', col: 'hold_release', kind: 'jsonb' },
  { schemaKey: 'hold_keep', col: 'hold_keep', kind: 'jsonb' },
  {
    schemaKey: 'programme_cashback_held_at',
    col: 'programme_cashback_held_at',
    kind: 'date',
  },
  {
    schemaKey: 'cap_currency_held_at',
    col: 'cap_currency_held_at',
    kind: 'date',
  },
  {
    schemaKey: 'lifecycle_transition_version',
    col: 'lifecycle_transition_version',
    kind: 'bigint',
    defaultValue: 0,
  },
  {
    schemaKey: 'lifecycle_transition_id',
    col: 'lifecycle_transition_id',
    kind: 'string',
  },
  {
    schemaKey: 'lifecycle_occurred_at',
    col: 'lifecycle_occurred_at',
    kind: 'date',
  },
  {
    schemaKey: 'lifecycle_ordering_key',
    col: 'lifecycle_ordering_key',
    kind: 'string',
  },
  {
    schemaKey: 'lifecycle_payload_hash',
    col: 'lifecycle_payload_hash',
    kind: 'string',
  },
  {
    schemaKey: 'quest_synthetic_reward',
    col: 'quest_synthetic_reward',
    kind: 'boolean',
    defaultValue: false,
  },
  {
    schemaKey: 'reward_idempotency_key',
    col: 'reward_idempotency_key',
    kind: 'string',
  },
  {
    schemaKey: 'reward_idempotency_effect_hash',
    col: 'reward_idempotency_effect_hash',
    kind: 'string',
  },
  {
    schemaKey: 'reward_idempotency_actor_id',
    col: 'reward_idempotency_actor_id',
    kind: 'string',
  },
  {
    schemaKey: 'admin_manual_effect_hash',
    col: 'admin_manual_effect_hash',
    kind: 'string',
  },
  { schemaKey: 'quest_payout_key', col: 'quest_payout_key', kind: 'string' },
  {
    schemaKey: 'referral_bonus_payout_key',
    col: 'referral_bonus_payout_key',
    kind: 'string',
  },
  {
    schemaKey: 'referral_bonus_source_conversion_id',
    col: 'referral_bonus_source_conversion_id',
    kind: 'bigint',
  },
  {
    schemaKey: 'referral_bonus_settled_at',
    col: 'referral_bonus_settled_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_void_reason',
    col: 'referral_bonus_void_reason',
    kind: 'string',
  },
  {
    schemaKey: 'referral_bonus_slot_freed_at',
    col: 'referral_bonus_slot_freed_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_reversal_open_at',
    col: 'referral_bonus_reversal_open_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_reversal_count',
    col: 'referral_bonus_reversal_count',
    kind: 'integer',
  },
  {
    schemaKey: 'referral_bonus_reversal_final_at',
    col: 'referral_bonus_reversal_final_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_status',
    col: 'referral_bonus_dispatch_status',
    kind: 'string',
  },
  {
    schemaKey: 'referral_bonus_dispatch_outcome',
    col: 'referral_bonus_dispatch_outcome',
    kind: 'string',
  },
  {
    schemaKey: 'referral_bonus_dispatch_settled_at',
    col: 'referral_bonus_dispatch_settled_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_attempts',
    col: 'referral_bonus_dispatch_attempts',
    kind: 'integer',
  },
  {
    schemaKey: 'referral_bonus_dispatch_last_error',
    col: 'referral_bonus_dispatch_last_error',
    kind: 'string',
  },
  {
    schemaKey: 'referral_bonus_dispatch_next_attempt_at',
    col: 'referral_bonus_dispatch_next_attempt_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_percent',
    col: 'referral_bonus_dispatch_percent',
    kind: 'decimal',
  },
  {
    schemaKey: 'legacy_point_reconciliation_status',
    col: 'legacy_point_reconciliation_status',
    kind: 'string',
  },
  {
    schemaKey: 'legacy_point_reconciliation_version',
    col: 'legacy_point_reconciliation_version',
    kind: 'integer',
  },
  {
    schemaKey: 'legacy_point_payout_key',
    col: 'legacy_point_payout_key',
    kind: 'string',
  },
  {
    schemaKey: 'legacy_point_amount',
    col: 'legacy_point_amount',
    kind: 'decimal',
    hasIsNullCompanion: true,
  },
  {
    schemaKey: 'legacy_point_reconciled_at',
    col: 'legacy_point_reconciled_at',
    kind: 'date',
  },
  {
    schemaKey: 'legacy_point_completed_at',
    col: 'legacy_point_completed_at',
    kind: 'date',
  },
  {
    schemaKey: 'legacy_point_reversal_key',
    col: 'legacy_point_reversal_key',
    kind: 'string',
  },
  {
    schemaKey: 'legacy_point_reversed_at',
    col: 'legacy_point_reversed_at',
    kind: 'date',
  },
  {
    schemaKey: 'legacy_point_balance_only',
    col: 'legacy_point_balance_only',
    kind: 'boolean',
  },
  {
    schemaKey: 'purchase_points_held_at',
    col: 'purchase_points_held_at',
    kind: 'date',
  },
  {
    schemaKey: 'purchase_points_hold_reason',
    col: 'purchase_points_hold_reason',
    kind: 'string',
  },
  {
    schemaKey: 'createdAt',
    col: 'created_at',
    kind: 'date',
    hasKindCompanion: true,
    hasRawCompanion: true,
  },
  { schemaKey: 'updatedAt', col: 'updated_at', kind: 'date' },
];

const FIELD_BY_SCHEMA_KEY = new Map(
  CONVERSION_FIELDS.map((def) => [def.schemaKey, def]),
);
const LEGACY_READ_STATE_FIELDS = [
  'updatedAt',
  'conversion_status',
  'payout',
] as const;

type KeyOrderNode =
  { k: string[]; c: Record<string, KeyOrderNode> } | KeyOrderNode[] | null;

function captureKeyOrder(value: unknown): KeyOrderNode {
  if (Array.isArray(value)) {
    return value.map(captureKeyOrder);
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const keys = Object.keys(value);
      const children: Record<string, KeyOrderNode> = {};
      for (const key of keys) {
        children[key] = captureKeyOrder(
          (value as Record<string, unknown>)[key],
        );
      }
      return { k: keys, c: children };
    }
  }
  return null;
}

function restoreKeyOrder(value: unknown, tree: KeyOrderNode): unknown {
  if (tree === null || tree === undefined) return value;
  if (Array.isArray(tree) && Array.isArray(value)) {
    return value.map((item, idx) => restoreKeyOrder(item, tree[idx] ?? null));
  }
  if (
    !Array.isArray(tree) &&
    typeof tree === 'object' &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of tree.k) {
      if (key in obj) {
        out[key] = restoreKeyOrder(obj[key], tree.c[key] ?? null);
      }
    }
    for (const key of Object.keys(obj)) {
      if (!(key in out)) {
        out[key] = obj[key];
      }
    }
    return out;
  }
  return value;
}

function sameValueOrdered(a: unknown, b: unknown): boolean {
  const normA = a ?? null;
  const normB = b ?? null;
  if (normA === normB) return true;
  if (normA instanceof Date && normB instanceof Date) {
    return normA.getTime() === normB.getTime();
  }
  if (normA instanceof Types.ObjectId && normB instanceof Types.ObjectId) {
    return normA.equals(normB);
  }
  if (Array.isArray(normA) && Array.isArray(normB)) {
    if (normA.length !== normB.length) return false;
    return normA.every((item, i) => sameValueOrdered(item, normB[i]));
  }
  if (
    typeof normA === 'object' &&
    normA !== null &&
    typeof normB === 'object' &&
    normB !== null &&
    !(normA instanceof Date) &&
    !(normB instanceof Date) &&
    !Array.isArray(normA) &&
    !Array.isArray(normB)
  ) {
    const keysA = Object.keys(normA);
    const keysB = Object.keys(normB);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
      if (keysA[i] !== keysB[i]) return false;
      const key = keysA[i]!;
      if (
        !sameValueOrdered(
          (normA as Record<string, unknown>)[key],
          (normB as Record<string, unknown>)[key],
        )
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function getNestedValue(row: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = row;
  for (const part of parts) {
    if (
      current === null ||
      current === undefined ||
      typeof current !== 'object'
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function escapeRegExp(pattern: string): string {
  return pattern;
}

function matchesMongoFilter(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key.startsWith('$')) {
      const op = key.slice(1);
      if (op === 'and' && Array.isArray(expected)) {
        if (
          !expected.every((sub) =>
            matchesMongoFilter(row, sub as Record<string, unknown>),
          )
        ) {
          return false;
        }
        continue;
      }
      if (op === 'or' && Array.isArray(expected)) {
        if (
          !expected.some((sub) =>
            matchesMongoFilter(row, sub as Record<string, unknown>),
          )
        ) {
          return false;
        }
        continue;
      }
      if (op === 'nor' && Array.isArray(expected)) {
        if (
          expected.some((sub) =>
            matchesMongoFilter(row, sub as Record<string, unknown>),
          )
        ) {
          return false;
        }
        continue;
      }
      return false;
    }

    const actual = getNestedValue(row, key);
    if (
      expected !== null &&
      typeof expected === 'object' &&
      !(expected instanceof Date) &&
      !(expected instanceof Types.ObjectId) &&
      !Array.isArray(expected) &&
      Object.keys(expected).some((k) => k.startsWith('$'))
    ) {
      for (const [opKey, opVal] of Object.entries(
        expected as Record<string, unknown>,
      )) {
        const op = opKey.startsWith('$') ? opKey.slice(1) : opKey;
        switch (op) {
          case 'eq':
            if (!sameValueOrdered(actual, opVal)) return false;
            break;
          case 'ne':
            if (sameValueOrdered(actual, opVal)) return false;
            break;
          case 'in':
            if (
              !Array.isArray(opVal) ||
              !opVal.some((v) => sameValueOrdered(actual, v))
            ) {
              return false;
            }
            break;
          case 'nin':
            if (
              Array.isArray(opVal) &&
              opVal.some((v) => sameValueOrdered(actual, v))
            ) {
              return false;
            }
            break;
          case 'exists': {
            const exists = actual !== undefined;
            if (Boolean(opVal) !== exists) return false;
            break;
          }
          case 'gt':
            if (
              !(
                typeof actual === 'number' &&
                typeof opVal === 'number' &&
                actual > opVal
              ) &&
              !(
                actual instanceof Date &&
                opVal instanceof Date &&
                actual.getTime() > opVal.getTime()
              )
            ) {
              return false;
            }
            break;
          case 'gte':
            if (
              !(
                typeof actual === 'number' &&
                typeof opVal === 'number' &&
                actual >= opVal
              ) &&
              !(
                actual instanceof Date &&
                opVal instanceof Date &&
                actual.getTime() >= opVal.getTime()
              )
            ) {
              return false;
            }
            break;
          case 'lt':
            if (
              !(
                typeof actual === 'number' &&
                typeof opVal === 'number' &&
                actual < opVal
              ) &&
              !(
                actual instanceof Date &&
                opVal instanceof Date &&
                actual.getTime() < opVal.getTime()
              )
            ) {
              return false;
            }
            break;
          case 'lte':
            if (
              !(
                typeof actual === 'number' &&
                typeof opVal === 'number' &&
                actual <= opVal
              ) &&
              !(
                actual instanceof Date &&
                opVal instanceof Date &&
                actual.getTime() <= opVal.getTime()
              )
            ) {
              return false;
            }
            break;
          case 'regex':
            if (
              typeof actual !== 'string' ||
              !(
                opVal instanceof RegExp
                  ? opVal
                  : new RegExp(escapeRegExp(String(opVal)))
              ).test(actual)
            ) {
              return false;
            }
            break;
          default:
            return false;
        }
      }
    } else {
      if (expected === null) {
        if (actual !== null && actual !== undefined) return false;
      } else if (!sameValueOrdered(actual, expected)) {
        return false;
      }
    }
  }
  return true;
}

function conversionSelectColumns(): PgSqlFragment {
  const parts: PgSqlFragment[] = [pgSql`id`];
  for (const def of CONVERSION_FIELDS) {
    if (def.kind === 'date') {
      parts.push(utcIsoSelect(def.col, def.col));
    } else if (def.kind === 'decimal' || def.kind === 'bigint') {
      parts.push(pgSql`${pgRaw(def.col)}::text AS ${pgRaw(def.col)}`);
    } else {
      parts.push(pgSql`${pgRaw(def.col)}`);
    }
    if (def.hasKindCompanion) parts.push(pgSql`${pgRaw(`${def.col}_kind`)}`);
    if (def.hasRawCompanion) parts.push(pgSql`${pgRaw(`${def.col}_raw`)}`);
    if (def.hasIsNullCompanion)
      parts.push(pgSql`${pgRaw(`${def.col}_is_null`)}`);
  }
  parts.push(
    pgSql`version`,
    pgSql`stored_null_keys`,
    pgSql`stored_absent_keys`,
    pgSql`raw_key_order`,
    pgSql`extra`,
  );
  return pgJoin(parts, ', ');
}

function rawDbRowToStored(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(String(raw.id)),
  };
  const absent = new Set<string>(
    Array.isArray(raw.stored_absent_keys)
      ? (raw.stored_absent_keys as string[])
      : [],
  );
  const nullKeys = new Set<string>(
    Array.isArray(raw.stored_null_keys)
      ? (raw.stored_null_keys as string[])
      : [],
  );

  for (const def of CONVERSION_FIELDS) {
    if (absent.has(def.schemaKey)) continue;
    if (nullKeys.has(def.schemaKey)) {
      out[def.schemaKey] = null;
      continue;
    }

    const colKind = def.hasKindCompanion
      ? (raw[`${def.col}_kind`] as string | null)
      : null;
    const colRaw = def.hasRawCompanion ? raw[`${def.col}_raw`] : undefined;

    if (colKind === 'null') {
      out[def.schemaKey] = null;
      continue;
    }
    if (
      (colKind === 'text' ||
        colKind === 'raw' ||
        colKind === 'json' ||
        colKind === 'string' ||
        colKind === 'number') &&
      colRaw !== undefined &&
      colRaw !== null
    ) {
      out[def.schemaKey] = colRaw;
      continue;
    }
    if (
      !def.hasKindCompanion &&
      def.hasRawCompanion &&
      colRaw !== undefined &&
      colRaw !== null
    ) {
      out[def.schemaKey] = colRaw;
      continue;
    }
    if (def.hasIsNullCompanion && raw[`${def.col}_is_null`] === true) {
      out[def.schemaKey] = null;
      continue;
    }

    const value = raw[def.col];
    if (value === null || value === undefined) continue;

    switch (def.kind) {
      case 'objectid':
        out[def.schemaKey] = toObjectId(String(value));
        break;
      case 'date': {
        const parsed = parseUtcDate(value);
        if (parsed !== undefined) out[def.schemaKey] = parsed;
        break;
      }
      case 'bigint':
      case 'integer':
      case 'decimal':
        out[def.schemaKey] = Number(value);
        break;
      case 'jsonb':
        if (def.schemaKey === 'raw' && raw.raw_key_order) {
          out[def.schemaKey] = restoreKeyOrder(
            value,
            raw.raw_key_order as KeyOrderNode,
          );
        } else {
          out[def.schemaKey] = value;
        }
        break;
      default:
        out[def.schemaKey] = value;
    }
  }

  if (raw.extra && typeof raw.extra === 'object') {
    for (const [key, val] of Object.entries(
      raw.extra as Record<string, unknown>,
    )) {
      if (key === '__v') {
        out.__v = val;
        continue;
      }
      Object.defineProperty(out, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return out;
}

function castStoredConversionRow(
  stored: Record<string, unknown>,
): LegacyConversionRow {
  const out: LegacyConversionRow = {
    _id: stored._id,
  };
  for (const def of CONVERSION_FIELDS) {
    if (def.schemaKey in stored) {
      const val = stored[def.schemaKey];
      if (val === undefined) continue;
      if (val === null) {
        out[def.schemaKey] = null;
        continue;
      }
      switch (def.kind) {
        case 'decimal':
        case 'bigint':
        case 'integer':
          out[def.schemaKey] = Number(val);
          break;
        case 'date':
          out[def.schemaKey] =
            val instanceof Date ? val : new Date(String(val));
          break;
        case 'objectid':
          out[def.schemaKey] =
            val instanceof Types.ObjectId ? val : toObjectId(String(val));
          break;
        default:
          out[def.schemaKey] = val;
      }
    } else if (def.defaultValue !== undefined) {
      out[def.schemaKey] = def.defaultValue;
    }
  }
  if ('__v' in stored) out.__v = stored.__v;
  return out;
}

function buildKeyWhere(key: LegacyConversionKey): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  for (const [k, v] of Object.entries(key)) {
    if (k === '_id') {
      clauses.push(pgSql`id = ${toObjectIdHex(v)}`);
      continue;
    }
    const def = FIELD_BY_SCHEMA_KEY.get(k);
    if (!def) {
      clauses.push(pgSql`extra->${k} = ${JSON.stringify(v)}::jsonb`);
      continue;
    }
    if (def.kind === 'bigint' || def.kind === 'decimal') {
      clauses.push(
        pgSql`${pgRaw(def.col)} = ${String(v)}::numeric AND NOT (${pgRaw('COALESCE(stored_absent_keys, ARRAY[]::text[])')} @> ARRAY[${k}]::text[])`,
      );
    } else if (def.kind === 'objectid') {
      clauses.push(pgSql`${pgRaw(def.col)} = ${toObjectIdHex(v)}`);
    } else {
      clauses.push(pgSql`${pgRaw(def.col)} = ${String(v)}`);
    }
  }
  return clauses;
}

function encodeConversionInsertColumns(
  doc: Record<string, unknown>,
  syntheticConversionId: bigint,
  includeNotNullDefaults: boolean,
): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const idHex = toObjectIdHex(doc._id ?? new Types.ObjectId());
  const columns: string[] = ['id'];
  const values: PgSqlFragment[] = [pgSql`${idHex}`];

  const absentKeys = new Set<string>();
  const nullKeys = new Set<string>();
  const extra: Record<string, unknown> = {};
  let rawKeyOrder: KeyOrderNode = null;

  for (const [key, val] of Object.entries(doc)) {
    if (key === '_id' || val === undefined) continue;
    if (!FIELD_BY_SCHEMA_KEY.has(key)) {
      extra[key] = val;
    }
  }

  for (const def of CONVERSION_FIELDS) {
    const hasKey = def.schemaKey in doc && doc[def.schemaKey] !== undefined;
    if (!hasKey) {
      if (includeNotNullDefaults && def.notNullDefault !== undefined) {
        absentKeys.add(def.schemaKey);
        const fallback =
          def.schemaKey === 'conversion_id'
            ? Number(syntheticConversionId)
            : def.notNullDefault;
        columns.push(def.col);
        if (def.kind === 'date') {
          values.push(utcDateBind(fallback as Date));
        } else if (def.kind === 'bigint') {
          values.push(pgSql`${String(fallback)}::bigint`);
        } else if (def.kind === 'decimal') {
          values.push(pgSql`${String(fallback)}`);
        } else {
          values.push(pgSql`${String(fallback)}`);
        }
      }
      continue;
    }

    const val = doc[def.schemaKey];
    if (val === null) {
      nullKeys.add(def.schemaKey);
      if (def.notNullDefault !== undefined) {
        columns.push(def.col);
        const fallback =
          def.schemaKey === 'conversion_id'
            ? Number(syntheticConversionId)
            : def.notNullDefault;
        if (def.kind === 'date') values.push(utcDateBind(fallback as Date));
        else if (def.kind === 'bigint')
          values.push(pgSql`${String(fallback)}::bigint`);
        else values.push(pgSql`${String(fallback)}`);
      }
      continue;
    }

    if (
      def.hasRawCompanion &&
      ((def.kind === 'decimal' && typeof val !== 'number') ||
        (def.kind === 'bigint' && typeof val !== 'number'))
    ) {
      if (def.hasKindCompanion) {
        columns.push(`${def.col}_kind`);
        values.push(pgSql`${typeof val === 'string' ? 'text' : 'raw'}`);
      }
      columns.push(`${def.col}_raw`);
      values.push(pgSql`${JSON.stringify(val)}::jsonb`);
      if (def.notNullDefault !== undefined) {
        columns.push(def.col);
        values.push(pgSql`${String(def.notNullDefault)}`);
      }
      continue;
    }

    columns.push(def.col);
    switch (def.kind) {
      case 'objectid':
        values.push(pgSql`${toObjectIdHex(val)}`);
        break;
      case 'date':
        values.push(utcDateBind(val as Date | string | number));
        break;
      case 'bigint':
        values.push(pgSql`${Number(val)}::bigint`);
        break;
      case 'integer':
        values.push(pgSql`${Number(val)}::integer`);
        break;
      case 'decimal':
        values.push(pgSql`${String(val)}`);
        break;
      case 'boolean':
        values.push(pgSql`${Boolean(val)}::boolean`);
        break;
      case 'string_array':
        values.push(pgSql`${val as string[]}::text[]`);
        break;
      case 'jsonb':
        if (def.schemaKey === 'raw') {
          rawKeyOrder = captureKeyOrder(val);
        }
        values.push(pgSql`${JSON.stringify(val)}::jsonb`);
        break;
      default:
        values.push(pgSql`${String(val)}`);
    }
  }

  if (absentKeys.size > 0) {
    columns.push('stored_absent_keys');
    values.push(pgSql`${[...absentKeys]}::text[]`);
  }
  if (nullKeys.size > 0) {
    columns.push('stored_null_keys');
    values.push(pgSql`${[...nullKeys]}::text[]`);
  }
  if (rawKeyOrder !== null) {
    columns.push('raw_key_order');
    values.push(pgSql`${JSON.stringify(rawKeyOrder)}::jsonb`);
  }
  if (Object.keys(extra).length > 0) {
    columns.push('extra');
    values.push(pgSql`${JSON.stringify(extra)}::jsonb`);
  }

  return { columns, values };
}

function buildConversionUpdateSets(
  setFields: Record<string, unknown>,
  existingRow: Record<string, unknown> | null,
  bumpUpdatedAt = true,
): PgSqlFragment[] {
  const sets: PgSqlFragment[] = [];
  const nextAbsent = new Set<string>(
    Array.isArray(existingRow?.stored_absent_keys)
      ? (existingRow.stored_absent_keys as string[])
      : [],
  );
  const nextNull = new Set<string>(
    Array.isArray(existingRow?.stored_null_keys)
      ? (existingRow.stored_null_keys as string[])
      : [],
  );
  const nextExtra: Record<string, unknown> =
    existingRow?.extra && typeof existingRow.extra === 'object'
      ? { ...(existingRow.extra as Record<string, unknown>) }
      : {};
  let extraChanged = false;
  let updatedAtProvided = false;

  for (const [key, val] of Object.entries(setFields)) {
    if (key === '_id' || val === undefined) continue;
    if (key === 'updatedAt') updatedAtProvided = true;
    const def = FIELD_BY_SCHEMA_KEY.get(key);
    if (!def) {
      nextExtra[key] = val;
      extraChanged = true;
      continue;
    }

    nextAbsent.delete(def.schemaKey);
    if (val === null) {
      nextNull.add(def.schemaKey);
      if (def.notNullDefault === undefined) {
        sets.push(pgSql`${pgRaw(def.col)} = NULL`);
      }
      if (def.hasKindCompanion) {
        sets.push(pgSql`${pgRaw(`${def.col}_kind`)} = 'null'`);
      }
      continue;
    }

    nextNull.delete(def.schemaKey);
    if (
      def.hasRawCompanion &&
      ((def.kind === 'decimal' && typeof val !== 'number') ||
        (def.kind === 'bigint' && typeof val !== 'number'))
    ) {
      if (def.hasKindCompanion) {
        sets.push(
          pgSql`${pgRaw(`${def.col}_kind`)} = ${typeof val === 'string' ? 'text' : 'raw'}`,
        );
      }
      sets.push(
        pgSql`${pgRaw(`${def.col}_raw`)} = ${JSON.stringify(val)}::jsonb`,
      );
      continue;
    }

    if (def.hasKindCompanion)
      sets.push(pgSql`${pgRaw(`${def.col}_kind`)} = NULL`);
    if (def.hasRawCompanion)
      sets.push(pgSql`${pgRaw(`${def.col}_raw`)} = NULL`);

    switch (def.kind) {
      case 'objectid':
        sets.push(pgSql`${pgRaw(def.col)} = ${toObjectIdHex(val)}`);
        break;
      case 'date':
        sets.push(
          pgSql`${pgRaw(def.col)} = ${utcDateBind(val as Date | string | number)}`,
        );
        break;
      case 'bigint':
        sets.push(pgSql`${pgRaw(def.col)} = ${Number(val)}::bigint`);
        break;
      case 'integer':
        sets.push(pgSql`${pgRaw(def.col)} = ${Number(val)}::integer`);
        break;
      case 'decimal':
        sets.push(pgSql`${pgRaw(def.col)} = ${String(val)}`);
        break;
      case 'boolean':
        sets.push(pgSql`${pgRaw(def.col)} = ${Boolean(val)}::boolean`);
        break;
      case 'string_array':
        sets.push(pgSql`${pgRaw(def.col)} = ${val as string[]}::text[]`);
        break;
      case 'jsonb':
        if (def.schemaKey === 'raw') {
          const order = captureKeyOrder(val);
          sets.push(
            pgSql`raw_key_order = ${order ? JSON.stringify(order) : null}::jsonb`,
          );
        }
        sets.push(pgSql`${pgRaw(def.col)} = ${JSON.stringify(val)}::jsonb`);
        break;
      default:
        sets.push(pgSql`${pgRaw(def.col)} = ${String(val)}`);
    }
  }

  sets.push(
    pgSql`stored_absent_keys = ${nextAbsent.size > 0 ? [...nextAbsent] : null}::text[]`,
  );
  sets.push(
    pgSql`stored_null_keys = ${nextNull.size > 0 ? [...nextNull] : null}::text[]`,
  );
  if (extraChanged) {
    sets.push(
      pgSql`extra = ${Object.keys(nextExtra).length > 0 ? JSON.stringify(nextExtra) : null}::jsonb`,
    );
  }
  if (bumpUpdatedAt && !updatedAtProvided) {
    sets.push(pgSql`updated_at = ${utcDateBind(new Date())}`);
  }
  sets.push(pgSql`version = COALESCE(version, 0) + 1`);
  return sets;
}

function asDuplicateKeyError(cause: unknown): Error & { code: number } {
  const err = new Error(
    cause instanceof Error ? cause.message : 'E11000 duplicate key error',
  );
  return Object.assign(err, { code: 11000 });
}

/**
 * Direct-`pg` implementation of {@link ConversionLifecyclePort} backed by
 * `conversions` (`0006`/`0055`), `quest_conversion_transitions`, `quest_outbox`,
 * `quest_conversion_quarantine` (`0048`), and `conversion_merchant_order_claims` (`0054`).
 */
export class PostgresConversionLifecycleAdapter extends ConversionLifecyclePort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly transitionsTable: PgRawSql;
  private readonly outboxTable: PgRawSql;
  private readonly quarantinesTable: PgRawSql;
  private readonly claimsTable: PgRawSql;
  private readonly conversionsSeq: PgRawSql;

  constructor(connection: PgConnection | Pool, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.conversionsTable = pgTable('conversions', schema);
    this.transitionsTable = pgTable('quest_conversion_transitions', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
    this.quarantinesTable = pgTable('quest_conversion_quarantine', schema);
    this.claimsTable = pgTable('conversion_merchant_order_claims', schema);
    this.conversionsSeq = pgTable('conversions_seq', schema);
  }

  private async nextSyntheticConversionId(
    exec: PgQueryExecutor,
  ): Promise<bigint> {
    const seqName = this.conversionsSeq.sqlText;
    const row = await exec.queryOne<{ val: string }>(pgSql`
      SELECT nextval(${seqName})::text AS val
    `);
    const seqVal = BigInt(row?.val ?? '1');
    return -BigInt(1_000_000_000_000) - seqVal;
  }

  private async readConversionByKey(
    key: LegacyConversionKey,
    exec: PgQueryExecutor = this.db,
  ): Promise<{
    raw: Record<string, unknown>;
    stored: Record<string, unknown>;
  } | null> {
    const clauses = buildKeyWhere(key);
    if (clauses.length === 0) return null;
    const raw = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${pgJoin(clauses, ' AND ')}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!raw) return null;
    return { raw, stored: rawDbRowToStored(raw) };
  }

  async findLegacyConversion(
    key: LegacyConversionKey,
  ): Promise<LegacyConversionRow | null> {
    const found = await this.readConversionByKey(key);
    return found ? castStoredConversionRow(found.stored) : null;
  }

  async findLegacyConversionAsStored(
    key: LegacyConversionKey,
  ): Promise<{ stored: LegacyConversionRow; row: LegacyConversionRow } | null> {
    const found = await this.readConversionByKey(key);
    if (!found) return null;
    return {
      stored: found.stored,
      row: castStoredConversionRow(found.stored),
    };
  }

  async legacyConversionMatchesGuard(
    key: LegacyConversionKey,
    onlyIfStoredMatches: Record<string, unknown>,
  ): Promise<boolean> {
    const found = await this.readConversionByKey(key);
    if (!found) return false;
    return matchesMongoFilter(found.stored, onlyIfStoredMatches);
  }

  async legacyConversionStillAsRead(
    key: LegacyConversionKey,
    readState: LegacyReadState,
  ): Promise<boolean> {
    const found = await this.readConversionByKey(key);
    if (!found) return false;
    return matchesReadState(found.stored, readState);
  }

  async insertLegacyConversionIfAbsent(
    key: LegacyConversionKey,
    fields: LegacyConversionRow,
  ): Promise<boolean> {
    const now = new Date();
    const doc: Record<string, unknown> = {
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    const syntheticId =
      'conversion_id' in doc && doc.conversion_id !== undefined
        ? 0n
        : await this.nextSyntheticConversionId(this.db);
    const { columns, values } = encodeConversionInsertColumns(
      doc,
      syntheticId,
      true,
    );
    const colList = pgJoin(
      columns.map((c) => pgSql`${pgRaw(c)}`),
      ', ',
    );
    const valList = pgJoin(values, ', ');

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.conversionsTable} (${colList})
        VALUES (${valList})
      `);
      return true;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        const existing = await this.readConversionByKey(key);
        if (existing) return false;
      }
      throw error;
    }
  }

  async upsertFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<void> {
    if (
      Object.keys(key).some((k) => k in immutable && key[k] !== immutable[k])
    ) {
      throw Object.assign(
        new Error('Updating the path would create a conflict at a key field'),
        { code: 54 },
      );
    }

    const existing = await this.readConversionByKey(key);
    if (existing) {
      if (!matchesMongoFilter(existing.stored, immutable)) {
        throw asDuplicateKeyError(new Error('immutable fields differ'));
      }
      const sets = buildConversionUpdateSets(mutable, existing.raw, true);
      await this.db.execute(pgSql`
        UPDATE ${this.conversionsTable}
        SET ${pgJoin(sets, ', ')}
        WHERE id = ${toObjectIdHex(existing.stored._id)}
      `);
      return;
    }

    const now = new Date();
    const doc: Record<string, unknown> = {
      ...key,
      ...immutable,
      ...mutable,
      createdAt: now,
      updatedAt: now,
    };
    const syntheticId =
      'conversion_id' in doc && doc.conversion_id !== undefined
        ? 0n
        : await this.nextSyntheticConversionId(this.db);
    const { columns, values } = encodeConversionInsertColumns(
      doc,
      syntheticId,
      true,
    );
    const colList = pgJoin(
      columns.map((c) => pgSql`${pgRaw(c)}`),
      ', ',
    );
    const valList = pgJoin(values, ', ');

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.conversionsTable} (${colList})
        VALUES (${valList})
      `);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw asDuplicateKeyError(error);
      }
      throw error;
    }
  }

  async retryFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<boolean> {
    const existing = await this.readConversionByKey(key);
    if (!existing) return false;
    if (!matchesMongoFilter(existing.stored, immutable)) return false;

    const sets = buildConversionUpdateSets(mutable, existing.raw, true);
    const prevVersion = Number(existing.raw.version ?? 0);
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.conversionsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${toObjectIdHex(existing.stored._id)}
        AND COALESCE(version, 0) = ${prevVersion}
      RETURNING id
    `);
    return Boolean(updated);
  }

  async updateLegacyConversion(
    key: LegacyConversionKey,
    set: LegacyConversionRow,
    { absentFields, onlyIfStoredMatches, readState }: LegacyUpdateConditions,
  ): Promise<boolean> {
    const existing = await this.readConversionByKey(key);
    if (!existing) return false;

    for (const field of absentFields) {
      if (field in existing.stored) return false;
    }
    if (
      onlyIfStoredMatches &&
      !matchesMongoFilter(existing.stored, onlyIfStoredMatches)
    ) {
      return false;
    }
    if (readState && !matchesReadState(existing.stored, readState)) {
      return false;
    }

    const sets = buildConversionUpdateSets(set, existing.raw, true);
    const prevVersion = Number(existing.raw.version ?? 0);
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.conversionsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${toObjectIdHex(existing.stored._id)}
        AND COALESCE(version, 0) = ${prevVersion}
      RETURNING id
    `);
    return Boolean(updated);
  }

  async findJournalConversion(
    address: LegacyConversionKey,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    const exec = postgresExecutorOf(tx);
    const found = await this.readConversionByKey(address, exec);
    return found ? castStoredConversionRow(found.stored) : null;
  }

  async findUnmigratedInvolveConversion(
    conversionId: number,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    const exec = postgresExecutorOf(tx);
    const found = await this.readConversionByKey(
      { conversion_id: conversionId },
      exec,
    );
    if (!found) return null;
    if ('provider_conversion_id' in found.stored) return null;
    if ('source' in found.stored && found.stored.source !== 'involve') {
      return null;
    }
    return castStoredConversionRow(found.stored);
  }

  async journalConversionMatchesGuard(
    id: unknown,
    onlyIfStoredMatches: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const found = await this.readConversionByKey({ _id: id }, exec);
    if (!found) return false;
    return matchesMongoFilter(found.stored, onlyIfStoredMatches);
  }

  async projectJournalConversion(
    target: JournalProjectionTarget,
    set: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);

    if (target.kind === 'insert') {
      const existing = await this.readConversionByKey(target.address, exec);
      if (existing) {
        const sets = buildConversionUpdateSets(set, existing.raw, true);
        await exec.execute(pgSql`
          UPDATE ${this.conversionsTable}
          SET ${pgJoin(sets, ', ')}
          WHERE id = ${toObjectIdHex(existing.stored._id)}
        `);
        return true;
      }
      const now = new Date();
      const doc: Record<string, unknown> = {
        ...target.address,
        ...set,
        createdAt: now,
        updatedAt: now,
      };
      const syntheticId =
        'conversion_id' in doc && doc.conversion_id !== undefined
          ? 0n
          : await this.nextSyntheticConversionId(exec);
      const { columns, values } = encodeConversionInsertColumns(
        doc,
        syntheticId,
        true,
      );
      await exec.execute(pgSql`
        INSERT INTO ${this.conversionsTable} (${pgJoin(
          columns.map((c) => pgSql`${pgRaw(c)}`),
          ', ',
        )})
        VALUES (${pgJoin(values, ', ')})
      `);
      return true;
    }

    const existing = await this.readConversionByKey({ _id: target.id }, exec);
    if (!existing) return false;

    const currentHw = existing.stored.lifecycle_transition_version;
    if (target.kind === 'advance') {
      if (currentHw !== target.highWater) return false;
    } else {
      if (currentHw !== 0 && currentHw !== undefined) return false;
    }

    if (
      target.onlyIfStoredMatches &&
      !matchesMongoFilter(existing.stored, target.onlyIfStoredMatches)
    ) {
      return false;
    }

    const sets = buildConversionUpdateSets(set, existing.raw, true);
    const prevVersion = Number(existing.raw.version ?? 0);
    const updated = await exec.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.conversionsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${toObjectIdHex(existing.stored._id)}
        AND COALESCE(version, 0) = ${prevVersion}
      RETURNING id
    `);
    return Boolean(updated);
  }

  async insertJournalTransition(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const now = new Date();
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.transitionsTable} (
          id, transition_id, source, provider_account, provider_conversion_id,
          conversion_id, transition_version, from_status, to_status, event_type,
          occurred_at, ordering_key, payload_hash, previous, "current",
          quarantined, quarantine_reason, created_at, updated_at
        ) VALUES (
          ${toObjectIdHex(row._id ?? newObjectIdHex())},
          ${String(row.transition_id)},
          ${String(row.source)},
          ${String(row.provider_account)},
          ${String(row.provider_conversion_id)},
          ${row.conversion_id ? toObjectIdHex(row.conversion_id) : null},
          ${Number(row.transition_version)}::integer,
          ${typeof row.from_status === 'string' ? row.from_status : null},
          ${String(row.to_status)},
          ${String(row.event_type)},
          ${utcDateBind(row.occurred_at as Date)},
          ${String(row.ordering_key)},
          ${String(row.payload_hash)},
          ${row.previous ? JSON.stringify(row.previous) : null}::jsonb,
          ${JSON.stringify(row.current)}::jsonb,
          ${Boolean(row.quarantined ?? false)}::boolean,
          ${typeof row.quarantine_reason === 'string' ? row.quarantine_reason : null},
          ${utcDateBind((row.createdAt as Date) ?? now)},
          ${utcDateBind((row.updatedAt as Date) ?? now)}
        )
      `);
    } catch (error) {
      if (isPgUniqueViolation(error)) throw asDuplicateKeyError(error);
      throw error;
    }
  }

  async insertJournalOutbox(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const now = new Date();
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.outboxTable} (
          id, source_type, source_event_id, aggregate_id, event_type,
          transition_version, occurred_at, payload, status, attempts,
          available_at, created_at, updated_at
        ) VALUES (
          ${toObjectIdHex(row._id ?? newObjectIdHex())},
          ${String(row.source_type)},
          ${String(row.source_event_id)},
          ${String(row.aggregate_id)},
          ${String(row.event_type)},
          ${Number(row.transition_version)}::integer,
          ${utcDateBind(row.occurred_at as Date)},
          ${JSON.stringify(row.payload)}::jsonb,
          ${String(row.status)},
          ${Number(row.attempts ?? 0)}::integer,
          ${utcDateOrNullBind((row.available_at as Date | undefined) ?? null)},
          ${utcDateBind((row.createdAt as Date) ?? now)},
          ${utcDateBind((row.updatedAt as Date) ?? now)}
        )
      `);
    } catch (error) {
      if (isPgUniqueViolation(error)) throw asDuplicateKeyError(error);
      throw error;
    }
  }

  async insertQuarantineIfAbsent(
    row: ConversionQuarantineRow,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const now = new Date();
    await exec.execute(pgSql`
      INSERT INTO ${this.quarantinesTable} (
        id, ambiguity_key, source, provider_account, provider_conversion_id,
        reason, observed_high_water_version, payload, authoritative_payload,
        authoritative_verified_at, authoritative_source, status,
        resolved_at, resolution_transition_id, created_at, updated_at
      ) VALUES (
        ${toObjectIdHex(row._id ?? newObjectIdHex())},
        ${String(row.ambiguity_key)},
        ${String(row.source)},
        ${String(row.provider_account)},
        ${String(row.provider_conversion_id)},
        ${String(row.reason)},
        ${Number(row.observed_high_water_version)}::integer,
        ${JSON.stringify(row.payload)}::jsonb,
        ${row.authoritative_payload ? JSON.stringify(row.authoritative_payload) : null}::jsonb,
        ${utcDateOrNullBind((row.authoritative_verified_at as Date | undefined) ?? null)},
        ${typeof row.authoritative_source === 'string' ? row.authoritative_source : null},
        ${String(row.status ?? 'pending')},
        ${utcDateOrNullBind((row.resolved_at as Date | undefined) ?? null)},
        ${typeof row.resolution_transition_id === 'string' ? row.resolution_transition_id : null},
        ${utcDateBind((row.createdAt as Date) ?? now)},
        ${utcDateBind((row.updatedAt as Date) ?? now)}
      )
      ON CONFLICT (ambiguity_key) DO NOTHING
    `);
  }

  async findMerchantOrderOwner(
    identity: MerchantOrderIdentity,
    tx?: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    if (
      identity.strategy !== 'adv_sub2_line' &&
      identity.lineItemKey !== null
    ) {
      return null;
    }
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    let whereSql: PgSqlFragment;
    if (identity.strategy === 'adv_sub2_line') {
      whereSql = pgSql`
        merchant_id = ${identity.merchantId}::bigint
        AND NOT (COALESCE(stored_absent_keys, ARRAY[]::text[]) @> ARRAY['merchant_id']::text[])
        AND adv_sub2 = ${identity.normalizedOrderId}
        AND provider_conversion_id LIKE 'admin-order:%'
      `;
    } else if (identity.strategy === 'trip_booking') {
      whereSql = pgSql`
        merchant_id = ${identity.merchantId}::bigint
        AND NOT (COALESCE(stored_absent_keys, ARRAY[]::text[]) @> ARRAY['merchant_id']::text[])
        AND (
          adv_sub1 = ${identity.normalizedOrderId}
          OR adv_sub2 = ${identity.normalizedOrderId}
          OR adv_sub3 = ${identity.normalizedOrderId}
          OR adv_sub4 = ${identity.normalizedOrderId}
          OR adv_sub5 = ${identity.normalizedOrderId}
        )
      `;
    } else {
      whereSql = pgSql`
        merchant_id = ${identity.merchantId}::bigint
        AND NOT (COALESCE(stored_absent_keys, ARRAY[]::text[]) @> ARRAY['merchant_id']::text[])
        AND adv_sub2 = ${identity.normalizedOrderId}
      `;
    }

    const raw = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${whereSql}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? castStoredConversionRow(rawDbRowToStored(raw)) : null;
  }

  async claimMerchantOrder(
    row: MerchantOrderClaimRow,
    tx: TransactionToken | null,
  ): Promise<Record<string, unknown> | null> {
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const rowExtra = row as Record<string, unknown>;
    const knownClaimKeys = new Set([
      '_id',
      'canonical_identity',
      'merchant_id',
      'source',
      'provider_account',
      'provider_conversion_id',
      'normalized_order_id',
      'line_item_key',
      'strategy',
      'created_at',
    ]);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rowExtra)) {
      if (!knownClaimKeys.has(k) && v !== undefined) extra[k] = v;
    }

    await exec.execute(pgSql`
      INSERT INTO ${this.claimsTable} (
        id, canonical_identity, merchant_id, source, provider_account,
        provider_conversion_id, normalized_order_id, line_item_key,
        strategy, created_at, extra
      ) VALUES (
        ${row._id},
        ${row.canonical_identity},
        ${row.merchant_id}::bigint,
        ${row.source},
        ${row.provider_account},
        ${row.provider_conversion_id},
        ${typeof rowExtra.normalized_order_id === 'string' ? rowExtra.normalized_order_id : null},
        ${typeof rowExtra.line_item_key === 'string' ? rowExtra.line_item_key : null},
        ${typeof rowExtra.strategy === 'string' ? rowExtra.strategy : null},
        ${utcDateBind(row.created_at)},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
      ON CONFLICT (id) DO NOTHING
    `);

    return this.readClaimById(row._id, exec);
  }

  async findMerchantOrderClaim(
    claimId: string,
  ): Promise<Record<string, unknown> | null> {
    return this.readClaimById(claimId, this.db);
  }

  private async readClaimById(
    claimId: string,
    exec: PgQueryExecutor,
  ): Promise<Record<string, unknown> | null> {
    const raw = await exec.queryOne<{
      id: string;
      canonical_identity: string;
      merchant_id: string;
      source: string;
      provider_account: string;
      provider_conversion_id: string;
      normalized_order_id: string | null;
      line_item_key: string | null;
      strategy: string | null;
      created_at: string;
      extra: Record<string, unknown> | null;
    }>(pgSql`
      SELECT
        id,
        canonical_identity,
        merchant_id::text AS merchant_id,
        source,
        provider_account,
        provider_conversion_id,
        normalized_order_id,
        line_item_key,
        strategy,
        ${utcIsoSelect('created_at', 'created_at')},
        extra
      FROM ${this.claimsTable}
      WHERE id = ${claimId}
    `);
    if (!raw) return null;
    const out: Record<string, unknown> = {
      _id: raw.id,
      canonical_identity: raw.canonical_identity,
      merchant_id: Number(raw.merchant_id),
      source: raw.source,
      provider_account: raw.provider_account,
      provider_conversion_id: raw.provider_conversion_id,
      created_at: parseUtcDate(raw.created_at)!,
    };
    if (raw.normalized_order_id !== null) {
      out.normalized_order_id = raw.normalized_order_id;
    }
    if (raw.line_item_key !== null) out.line_item_key = raw.line_item_key;
    if (raw.strategy !== null) out.strategy = raw.strategy;
    if (raw.extra && typeof raw.extra === 'object') {
      for (const [k, v] of Object.entries(raw.extra)) {
        out[k] = v;
      }
    }
    return out;
  }
}

function matchesReadState(
  stored: Record<string, unknown>,
  readState: LegacyReadState,
): boolean {
  const fields = new Set<string>([
    ...LEGACY_READ_STATE_FIELDS,
    ...readState.writtenFields,
  ]);
  for (const field of fields) {
    const actual = stored[field] ?? null;
    const expected = readState.stored[field] ?? null;
    if (!sameValueOrdered(actual, expected)) return false;
  }
  return true;
}

export { encodeConversionInsertColumns, rawDbRowToStored };
