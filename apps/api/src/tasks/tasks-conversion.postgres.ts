import { Types } from 'mongoose';

import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';

import type { StoredConversion } from './tasks.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

/** Normalizes an ObjectId instance or 24-hex string into lowercase 24-hex text. */
export function normalizeObjectIdHex(id: unknown): string | null {
  if (id instanceof Types.ObjectId) return id.toHexString().toLowerCase();
  if (
    typeof id === 'object' &&
    id !== null &&
    'toHexString' in id &&
    typeof (id as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = (id as { toHexString(): string }).toHexString();
    return OBJECT_ID_HEX.test(hex) ? hex.toLowerCase() : null;
  }
  if (typeof id === 'string' && OBJECT_ID_HEX.test(id)) {
    return id.toLowerCase();
  }
  return null;
}

export function toObjectId(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex.toLowerCase());
}

/**
 * Full `conversions` projection for `TasksPort` and `LegacyPurchasePort`
 * (excluding bookkeeping `provider_shop_*` columns).
 */
export const CONVERSION_SELECT_COLUMNS = [
  'id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'tap_id',
  utcCol('tap_occurred_at'),
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
  'user_id',
  'merged_from_user_id',
  'attribution_source',
  'activation_event_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'order_number_keys',
  'conversion_status',
  'partner_status',
  utcCol('partner_paid_at'),
  utcCol('partner_approved_at'),
  utcCol('partner_reversal_open_at'),
  'partner_reversal_count',
  utcCol('datetime_conversion'),
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  utcCol('upsize_snapshot_at'),
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  utcCol('terms_snapshot_at'),
  'locked_cashback',
  'locked_payout',
  utcCol('locked_at'),
  'affiliate_remarks',
  'rejection_reason_type',
  'currency',
  'sale_amount',
  'payout',
  'base_payout',
  'bonus_payout',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  utcCol('ingest_fx_at'),
  'ingest_fx_pending',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'raw',
  'add_point',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'hold_release',
  'hold_keep',
  utcCol('programme_cashback_held_at'),
  utcCol('cap_currency_held_at'),
  'lifecycle_transition_version',
  'lifecycle_transition_id',
  utcCol('lifecycle_occurred_at'),
  'lifecycle_ordering_key',
  'lifecycle_payload_hash',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'reward_idempotency_effect_hash',
  'reward_idempotency_actor_id',
  'admin_manual_effect_hash',
  'quest_payout_key',
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
  utcCol('referral_bonus_settled_at'),
  'referral_bonus_void_reason',
  utcCol('referral_bonus_slot_freed_at'),
  utcCol('referral_bonus_reversal_open_at'),
  'referral_bonus_reversal_count',
  utcCol('referral_bonus_reversal_final_at'),
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  utcCol('referral_bonus_dispatch_settled_at'),
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  utcCol('referral_bonus_dispatch_next_attempt_at'),
  'referral_bonus_dispatch_percent',
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_amount',
  utcCol('legacy_point_reconciled_at'),
  utcCol('legacy_point_completed_at'),
  'legacy_point_reversal_key',
  utcCol('legacy_point_reversed_at'),
  'legacy_point_balance_only',
  utcCol('purchase_points_held_at'),
  'purchase_points_hold_reason',
  utcCol('created_at'),
  utcCol('updated_at'),
  'version',
  'stored_null_keys',
  'stored_absent_keys',
  'user_id_kind',
  'user_id_raw',
  'tap_id_raw',
  'offer_id_raw',
  'conversion_id_kind',
  'conversion_id_raw',
  'datetime_conversion_kind',
  'datetime_conversion_raw',
  'payout_kind',
  'payout_raw',
  'locked_cashback_kind',
  'locked_cashback_raw',
  'merchant_id_raw',
  'add_point_raw',
  'sale_amount_kind',
  'sale_amount_raw',
  'conversion_status_raw',
  'created_at_kind',
  'created_at_raw',
  'updated_at_kind',
  'updated_at_raw',
  'legacy_point_amount_is_null',
  'raw_key_order',
  'extra',
  'activation_event_id_kind',
  'activation_event_id_raw',
  'id_kind',
  'source_kind',
  'upsize_window_matched_is_null',
  'terms_fee_percent_is_null',
  'flagged_kind',
  'flagged_raw',
  'flag_source_kind',
  'flag_source_raw',
  'flag_reason_kind',
  'flag_reason_raw',
  'referral_bonus_payout_key_kind',
  'referral_bonus_payout_key_raw',
  'referral_bonus_source_conversion_id_kind',
  'referral_bonus_source_conversion_id_raw',
  'referral_bonus_dispatch_status_kind',
  'referral_bonus_dispatch_status_raw',
].join(', ');

type FieldKind = 'text' | 'number' | 'boolean' | 'date' | 'objectid' | 'jsonb';

interface ConversionFieldSpec {
  schemaKey: string;
  col: string;
  kind: FieldKind;
  hasKind?: boolean;
  hasRaw?: boolean;
  hasIsNull?: boolean;
}

const CONVERSION_FIELD_SPECS: readonly ConversionFieldSpec[] = [
  {
    schemaKey: 'conversion_id',
    col: 'conversion_id',
    kind: 'number',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'provider_conversion_id',
    col: 'provider_conversion_id',
    kind: 'text',
  },
  { schemaKey: 'provider_account', col: 'provider_account', kind: 'text' },
  { schemaKey: 'offer_id', col: 'offer_id', kind: 'number', hasRaw: true },
  { schemaKey: 'catalog_offer_id', col: 'catalog_offer_id', kind: 'number' },
  {
    schemaKey: 'catalog_offer_source',
    col: 'catalog_offer_source',
    kind: 'text',
  },
  { schemaKey: 'catalog_max_cap', col: 'catalog_max_cap', kind: 'number' },
  { schemaKey: 'catalog_currency', col: 'catalog_currency', kind: 'text' },
  {
    schemaKey: 'catalog_policy_version',
    col: 'catalog_policy_version',
    kind: 'number',
  },
  { schemaKey: 'offer_name', col: 'offer_name', kind: 'text' },
  { schemaKey: 'market', col: 'market', kind: 'text' },
  {
    schemaKey: 'merchant_id',
    col: 'merchant_id',
    kind: 'number',
    hasRaw: true,
  },
  { schemaKey: 'source', col: 'source', kind: 'text', hasKind: true },
  { schemaKey: 'network_account', col: 'network_account', kind: 'text' },
  { schemaKey: 'aff_sub1', col: 'aff_sub1', kind: 'text' },
  { schemaKey: 'aff_sub2', col: 'aff_sub2', kind: 'text' },
  { schemaKey: 'aff_sub3', col: 'aff_sub3', kind: 'text' },
  { schemaKey: 'aff_sub4', col: 'aff_sub4', kind: 'text' },
  { schemaKey: 'aff_sub5', col: 'aff_sub5', kind: 'text' },
  { schemaKey: 'tap_id', col: 'tap_id', kind: 'objectid', hasRaw: true },
  { schemaKey: 'tap_occurred_at', col: 'tap_occurred_at', kind: 'date' },
  { schemaKey: 'tap_partner', col: 'tap_partner', kind: 'text' },
  { schemaKey: 'tap_flow', col: 'tap_flow', kind: 'text' },
  {
    schemaKey: 'tap_client_platform',
    col: 'tap_client_platform',
    kind: 'text',
  },
  { schemaKey: 'tap_client_version', col: 'tap_client_version', kind: 'text' },
  {
    schemaKey: 'user_id',
    col: 'user_id',
    kind: 'objectid',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'merged_from_user_id',
    col: 'merged_from_user_id',
    kind: 'objectid',
  },
  { schemaKey: 'attribution_source', col: 'attribution_source', kind: 'text' },
  {
    schemaKey: 'activation_event_id',
    col: 'activation_event_id',
    kind: 'objectid',
    hasKind: true,
    hasRaw: true,
  },
  { schemaKey: 'adv_sub1', col: 'adv_sub1', kind: 'text' },
  { schemaKey: 'adv_sub2', col: 'adv_sub2', kind: 'text' },
  { schemaKey: 'adv_sub3', col: 'adv_sub3', kind: 'text' },
  { schemaKey: 'adv_sub4', col: 'adv_sub4', kind: 'text' },
  { schemaKey: 'adv_sub5', col: 'adv_sub5', kind: 'text' },
  { schemaKey: 'order_number_keys', col: 'order_number_keys', kind: 'jsonb' },
  {
    schemaKey: 'conversion_status',
    col: 'conversion_status',
    kind: 'text',
    hasRaw: true,
  },
  { schemaKey: 'partner_status', col: 'partner_status', kind: 'text' },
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
    kind: 'number',
  },
  {
    schemaKey: 'datetime_conversion',
    col: 'datetime_conversion',
    kind: 'date',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'upsize_window_matched',
    col: 'upsize_window_matched',
    kind: 'boolean',
    hasIsNull: true,
  },
  {
    schemaKey: 'upsize_max_cap_snapshot',
    col: 'upsize_max_cap_snapshot',
    kind: 'number',
  },
  { schemaKey: 'upsize_snapshot_at', col: 'upsize_snapshot_at', kind: 'date' },
  {
    schemaKey: 'terms_fee_percent',
    col: 'terms_fee_percent',
    kind: 'number',
    hasIsNull: true,
  },
  { schemaKey: 'terms_max_cap', col: 'terms_max_cap', kind: 'number' },
  { schemaKey: 'terms_member_rate', col: 'terms_member_rate', kind: 'number' },
  { schemaKey: 'terms_snapshot_at', col: 'terms_snapshot_at', kind: 'date' },
  {
    schemaKey: 'locked_cashback',
    col: 'locked_cashback',
    kind: 'number',
    hasKind: true,
    hasRaw: true,
  },
  { schemaKey: 'locked_payout', col: 'locked_payout', kind: 'number' },
  { schemaKey: 'locked_at', col: 'locked_at', kind: 'date' },
  { schemaKey: 'affiliate_remarks', col: 'affiliate_remarks', kind: 'text' },
  {
    schemaKey: 'rejection_reason_type',
    col: 'rejection_reason_type',
    kind: 'text',
  },
  { schemaKey: 'currency', col: 'currency', kind: 'text' },
  {
    schemaKey: 'sale_amount',
    col: 'sale_amount',
    kind: 'number',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'payout',
    col: 'payout',
    kind: 'number',
    hasKind: true,
    hasRaw: true,
  },
  { schemaKey: 'base_payout', col: 'base_payout', kind: 'number' },
  { schemaKey: 'bonus_payout', col: 'bonus_payout', kind: 'number' },
  { schemaKey: 'original_currency', col: 'original_currency', kind: 'text' },
  {
    schemaKey: 'original_sale_amount',
    col: 'original_sale_amount',
    kind: 'number',
  },
  { schemaKey: 'original_payout', col: 'original_payout', kind: 'number' },
  {
    schemaKey: 'original_base_payout',
    col: 'original_base_payout',
    kind: 'number',
  },
  {
    schemaKey: 'original_bonus_payout',
    col: 'original_bonus_payout',
    kind: 'number',
  },
  { schemaKey: 'ingest_fx_rate', col: 'ingest_fx_rate', kind: 'number' },
  { schemaKey: 'ingest_fx_at', col: 'ingest_fx_at', kind: 'date' },
  { schemaKey: 'ingest_fx_pending', col: 'ingest_fx_pending', kind: 'boolean' },
  { schemaKey: 'ingest_fx_source', col: 'ingest_fx_source', kind: 'text' },
  { schemaKey: 'ingest_fx_bot_day', col: 'ingest_fx_bot_day', kind: 'text' },
  {
    schemaKey: 'ingest_fx_last_good',
    col: 'ingest_fx_last_good',
    kind: 'boolean',
  },
  { schemaKey: 'raw', col: 'raw', kind: 'jsonb' },
  { schemaKey: 'add_point', col: 'add_point', kind: 'boolean', hasRaw: true },
  {
    schemaKey: 'flagged',
    col: 'flagged',
    kind: 'boolean',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'flag_reason',
    col: 'flag_reason',
    kind: 'text',
    hasKind: true,
    hasRaw: true,
  },
  { schemaKey: 'admin_flag_reason', col: 'admin_flag_reason', kind: 'text' },
  {
    schemaKey: 'flag_source',
    col: 'flag_source',
    kind: 'text',
    hasKind: true,
    hasRaw: true,
  },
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
    kind: 'number',
  },
  {
    schemaKey: 'lifecycle_transition_id',
    col: 'lifecycle_transition_id',
    kind: 'text',
  },
  {
    schemaKey: 'lifecycle_occurred_at',
    col: 'lifecycle_occurred_at',
    kind: 'date',
  },
  {
    schemaKey: 'lifecycle_ordering_key',
    col: 'lifecycle_ordering_key',
    kind: 'text',
  },
  {
    schemaKey: 'lifecycle_payload_hash',
    col: 'lifecycle_payload_hash',
    kind: 'text',
  },
  {
    schemaKey: 'quest_synthetic_reward',
    col: 'quest_synthetic_reward',
    kind: 'boolean',
  },
  {
    schemaKey: 'reward_idempotency_key',
    col: 'reward_idempotency_key',
    kind: 'text',
  },
  {
    schemaKey: 'reward_idempotency_effect_hash',
    col: 'reward_idempotency_effect_hash',
    kind: 'text',
  },
  {
    schemaKey: 'reward_idempotency_actor_id',
    col: 'reward_idempotency_actor_id',
    kind: 'text',
  },
  {
    schemaKey: 'admin_manual_effect_hash',
    col: 'admin_manual_effect_hash',
    kind: 'text',
  },
  { schemaKey: 'quest_payout_key', col: 'quest_payout_key', kind: 'text' },
  {
    schemaKey: 'referral_bonus_payout_key',
    col: 'referral_bonus_payout_key',
    kind: 'text',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'referral_bonus_source_conversion_id',
    col: 'referral_bonus_source_conversion_id',
    kind: 'number',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'referral_bonus_settled_at',
    col: 'referral_bonus_settled_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_void_reason',
    col: 'referral_bonus_void_reason',
    kind: 'text',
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
    kind: 'number',
  },
  {
    schemaKey: 'referral_bonus_reversal_final_at',
    col: 'referral_bonus_reversal_final_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_status',
    col: 'referral_bonus_dispatch_status',
    kind: 'text',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'referral_bonus_dispatch_outcome',
    col: 'referral_bonus_dispatch_outcome',
    kind: 'text',
  },
  {
    schemaKey: 'referral_bonus_dispatch_settled_at',
    col: 'referral_bonus_dispatch_settled_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_attempts',
    col: 'referral_bonus_dispatch_attempts',
    kind: 'number',
  },
  {
    schemaKey: 'referral_bonus_dispatch_last_error',
    col: 'referral_bonus_dispatch_last_error',
    kind: 'text',
  },
  {
    schemaKey: 'referral_bonus_dispatch_next_attempt_at',
    col: 'referral_bonus_dispatch_next_attempt_at',
    kind: 'date',
  },
  {
    schemaKey: 'referral_bonus_dispatch_percent',
    col: 'referral_bonus_dispatch_percent',
    kind: 'number',
  },
  {
    schemaKey: 'legacy_point_reconciliation_status',
    col: 'legacy_point_reconciliation_status',
    kind: 'text',
  },
  {
    schemaKey: 'legacy_point_reconciliation_version',
    col: 'legacy_point_reconciliation_version',
    kind: 'number',
  },
  {
    schemaKey: 'legacy_point_payout_key',
    col: 'legacy_point_payout_key',
    kind: 'text',
  },
  {
    schemaKey: 'legacy_point_amount',
    col: 'legacy_point_amount',
    kind: 'number',
    hasIsNull: true,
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
    kind: 'text',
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
    kind: 'text',
  },
  {
    schemaKey: 'createdAt',
    col: 'created_at',
    kind: 'date',
    hasKind: true,
    hasRaw: true,
  },
  {
    schemaKey: 'updatedAt',
    col: 'updated_at',
    kind: 'date',
    hasKind: true,
    hasRaw: true,
  },
  { schemaKey: '__v', col: 'version', kind: 'number' },
];

/** Maps a PostgreSQL `conversions` row to its Mongoose-shaped plain object. */
export function mapConversionSqlRow(
  raw: Record<string, unknown>,
): StoredConversion {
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

  for (const spec of CONVERSION_FIELD_SPECS) {
    if (absent.has(spec.schemaKey)) continue;
    if (nullKeys.has(spec.schemaKey)) {
      out[spec.schemaKey] = null;
      continue;
    }

    const colKind = spec.hasKind
      ? (raw[`${spec.col}_kind`] as string | null)
      : null;
    const colRaw = spec.hasRaw ? raw[`${spec.col}_raw`] : undefined;

    if (colKind === 'null') {
      out[spec.schemaKey] = null;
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
      out[spec.schemaKey] = colRaw;
      continue;
    }
    if (
      !spec.hasKind &&
      spec.hasRaw &&
      colRaw !== undefined &&
      colRaw !== null
    ) {
      out[spec.schemaKey] = colRaw;
      continue;
    }
    if (spec.hasIsNull && raw[`${spec.col}_is_null`] === true) {
      out[spec.schemaKey] = null;
      continue;
    }

    const value = raw[spec.col];
    if (value === null || value === undefined) continue;

    switch (spec.kind) {
      case 'objectid':
        out[spec.schemaKey] =
          typeof value === 'string' && OBJECT_ID_HEX.test(value)
            ? colKind === 'string'
              ? value
              : toObjectId(value)
            : value;
        break;
      case 'date': {
        const parsed = parseIsoDateOrNull(value);
        if (parsed !== null) out[spec.schemaKey] = parsed;
        break;
      }
      case 'number':
        out[spec.schemaKey] = Number(value);
        break;
      case 'jsonb':
      case 'boolean':
      case 'text':
      default:
        out[spec.schemaKey] = value;
        break;
    }
  }

  if (
    raw.extra !== null &&
    raw.extra !== undefined &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    for (const [key, val] of Object.entries(
      raw.extra as Record<string, unknown>,
    )) {
      if (absent.has(key)) continue;
      if (!(key in out)) {
        out[key] = val;
      }
    }
  }

  if (Array.isArray(raw.raw_key_order)) {
    const ordered: Record<string, unknown> = {};
    for (const key of raw.raw_key_order as unknown[]) {
      if (typeof key === 'string' && key in out) {
        ordered[key] = out[key];
      }
    }
    for (const [key, val] of Object.entries(out)) {
      if (!(key in ordered)) {
        ordered[key] = val;
      }
    }
    return ordered as StoredConversion;
  }

  return out as StoredConversion;
}
