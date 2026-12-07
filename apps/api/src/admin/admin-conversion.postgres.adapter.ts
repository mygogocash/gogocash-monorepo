import { Types } from 'mongoose';

import { adminPaidOnlyFactsProjection } from 'src/common/awaiting-partner-payment';
import { adminPartnerReversalProjection } from 'src/common/partner-reversal';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { lockedCashbackOf } from 'src/withdraw/cashback-lock';
import { isManualCatalogConversion } from 'src/withdraw/conversion-offer-identity.util';
import { isFeeExemptConversion } from 'src/withdraw/synthetic-payout-conversion';
import {
  resolveConversionUpsizeMaxCap,
  upsizeMaxCapEnforceFromEnv,
} from 'src/withdraw/upsize-max-cap';
import {
  cappedConversionNet,
  effectiveMaxCap,
  offCapOf,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
} from 'src/withdraw/withdraw-conversion-cap';

import {
  castError,
  compileMongoFilterToPg,
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  isPlainObject,
  runWithOptionalTimeout,
  type PgFilterFieldSpec,
} from './admin-3e3-pg.helpers';
import { utcCol, fromUtcIso, requireObjectIdHex } from './admin-b2-pg.helpers';
import {
  AdminConversionPort,
  type ConversionExportRow,
  type ConversionFilter,
  type ConversionListFee,
  type ConversionPaging,
  type ConversionRow,
  type InvolveConversionMember,
  type ManualConversionOffer,
  type MerchantOrderConversion,
  type StoredConversionMarket,
  type StoredMemberRow,
} from './admin-conversion.port';

const HEX_24 = /^[0-9a-f]{24}$/i;

function conversionFieldMap(
  alias: 'c' | '',
): ReadonlyMap<string, PgFilterFieldSpec> {
  const p = alias ? `${alias}.` : '';
  const nullKeys = pgRaw(`${p}stored_null_keys`);
  const absentKeys = pgRaw(`${p}stored_absent_keys`);
  const specs: PgFilterFieldSpec[] = [
    {
      fieldKey: '_id',
      colExpr: pgRaw(`${p}id`),
      kind: 'objectid',
      rawKindCol: pgRaw(`${p}id_kind`),
    },
    {
      fieldKey: 'conversion_id',
      colExpr: pgRaw(`${p}conversion_id`),
      kind: 'bigint',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}conversion_id_kind`),
      rawJsonCol: pgRaw(`${p}conversion_id_raw`),
    },
    {
      fieldKey: 'offer_id',
      colExpr: pgRaw(`${p}offer_id`),
      kind: 'bigint',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawJsonCol: pgRaw(`${p}offer_id_raw`),
    },
    {
      fieldKey: 'merchant_id',
      colExpr: pgRaw(`${p}merchant_id`),
      kind: 'bigint',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawJsonCol: pgRaw(`${p}merchant_id_raw`),
    },
    {
      fieldKey: 'user_id',
      colExpr: pgRaw(`${p}user_id`),
      kind: 'objectid',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}user_id_kind`),
      rawJsonCol: pgRaw(`${p}user_id_raw`),
    },
    {
      fieldKey: 'market',
      colExpr: pgRaw(`${p}market`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      isNullCol: pgRaw(
        `('market' = ANY(COALESCE(${p}stored_null_keys, '{}'::text[])))`,
      ),
    },
    {
      fieldKey: 'offer_name',
      colExpr: pgRaw(`${p}offer_name`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'source',
      colExpr: pgRaw(`${p}source`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}source_kind`),
    },
    {
      fieldKey: 'conversion_status',
      colExpr: pgRaw(`${p}conversion_status`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'aff_sub1',
      colExpr: pgRaw(`${p}aff_sub1`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'adv_sub1',
      colExpr: pgRaw(`${p}adv_sub1`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'adv_sub2',
      colExpr: pgRaw(`${p}adv_sub2`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'adv_sub3',
      colExpr: pgRaw(`${p}adv_sub3`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'adv_sub4',
      colExpr: pgRaw(`${p}adv_sub4`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'adv_sub5',
      colExpr: pgRaw(`${p}adv_sub5`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'datetime_conversion',
      colExpr: pgRaw(`${p}datetime_conversion`),
      kind: 'timestamptz',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}datetime_conversion_kind`),
    },
    {
      fieldKey: 'quest_synthetic_reward',
      colExpr: pgRaw(`${p}quest_synthetic_reward`),
      kind: 'boolean',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'flagged',
      colExpr: pgRaw(`${p}flagged`),
      kind: 'boolean',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}flagged_kind`),
    },
    {
      fieldKey: 'flag_reason',
      colExpr: pgRaw(`${p}flag_reason`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}flag_reason_kind`),
    },
    {
      fieldKey: 'rejection_reason_type',
      colExpr: pgRaw(`${p}rejection_reason_type`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'provider_conversion_id',
      colExpr: pgRaw(`${p}provider_conversion_id`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'provider_account',
      colExpr: pgRaw(`${p}provider_account`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'raw.source',
      colExpr: pgRaw(`(${p}raw->>'source')`),
      kind: 'text',
    },
  ];
  return new Map(specs.map((spec) => [spec.fieldKey, spec]));
}

const ALIASED_FIELDS = conversionFieldMap('c');
const UNALIASED_FIELDS = conversionFieldMap('');

type PgConversionFullRow = {
  id: string;
  id_kind: string | null;
  conversion_id: string | null;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string | null;
  offer_id_raw: unknown;
  catalog_offer_id: string | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  offer_name: string | null;
  market: string | null;
  merchant_id: string | null;
  merchant_id_raw: unknown;
  source: string | null;
  source_kind: string | null;
  network_account: string | null;
  aff_sub1: string | null;
  aff_sub2: string | null;
  aff_sub3: string | null;
  aff_sub4: string | null;
  aff_sub5: string | null;
  tap_id: string | null;
  tap_id_raw: unknown;
  tap_occurred_at: string | null;
  tap_partner: string | null;
  tap_flow: string | null;
  tap_client_platform: string | null;
  tap_client_version: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  merged_from_user_id: string | null;
  attribution_source: string | null;
  activation_event_id: string | null;
  activation_event_id_kind: string | null;
  activation_event_id_raw: unknown;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  order_number_keys: string[] | null;
  conversion_status: string | null;
  conversion_status_raw: unknown;
  partner_status: string | null;
  partner_paid_at: string | null;
  partner_approved_at: string | null;
  partner_reversal_open_at: string | null;
  partner_reversal_count: number | null;
  datetime_conversion: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  upsize_window_matched: boolean | null;
  upsize_window_matched_is_null: boolean | null;
  upsize_max_cap_snapshot: string | null;
  upsize_snapshot_at: string | null;
  terms_fee_percent: string | null;
  terms_fee_percent_is_null: boolean | null;
  terms_max_cap: string | null;
  terms_member_rate: string | null;
  terms_snapshot_at: string | null;
  locked_cashback: string | null;
  locked_cashback_kind: string | null;
  locked_cashback_raw: unknown;
  locked_payout: string | null;
  locked_at: string | null;
  affiliate_remarks: string | null;
  rejection_reason_type: string | null;
  currency: string | null;
  sale_amount: string | null;
  sale_amount_kind: string | null;
  sale_amount_raw: unknown;
  payout: string | null;
  payout_kind: string | null;
  payout_raw: unknown;
  base_payout: string | null;
  bonus_payout: string | null;
  original_currency: string | null;
  original_sale_amount: string | null;
  original_payout: string | null;
  original_base_payout: string | null;
  original_bonus_payout: string | null;
  ingest_fx_rate: string | null;
  ingest_fx_at: string | null;
  ingest_fx_pending: boolean | null;
  ingest_fx_source: string | null;
  ingest_fx_bot_day: string | null;
  ingest_fx_last_good: boolean | null;
  raw: unknown;
  add_point: boolean | null;
  add_point_raw: unknown;
  flagged: boolean | null;
  flagged_kind: string | null;
  flagged_raw: unknown;
  flag_reason: string | null;
  flag_reason_kind: string | null;
  flag_reason_raw: unknown;
  admin_flag_reason: string | null;
  flag_source: string | null;
  flag_source_kind: string | null;
  flag_source_raw: unknown;
  admin_flag_reason_flagged: boolean | null;
  hold_release: unknown;
  hold_keep: unknown;
  programme_cashback_held_at: string | null;
  cap_currency_held_at: string | null;
  lifecycle_transition_version: string | null;
  lifecycle_transition_id: string | null;
  lifecycle_occurred_at: string | null;
  lifecycle_ordering_key: string | null;
  lifecycle_payload_hash: string | null;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  reward_idempotency_effect_hash: string | null;
  reward_idempotency_actor_id: string | null;
  admin_manual_effect_hash: string | null;
  quest_payout_key: string | null;
  referral_bonus_payout_key: string | null;
  referral_bonus_payout_key_kind: string | null;
  referral_bonus_payout_key_raw: unknown;
  referral_bonus_source_conversion_id: string | null;
  referral_bonus_source_conversion_id_kind: string | null;
  referral_bonus_source_conversion_id_raw: unknown;
  referral_bonus_settled_at: string | null;
  referral_bonus_void_reason: string | null;
  referral_bonus_slot_freed_at: string | null;
  referral_bonus_reversal_open_at: string | null;
  referral_bonus_reversal_count: number | null;
  referral_bonus_reversal_final_at: string | null;
  referral_bonus_dispatch_status: string | null;
  referral_bonus_dispatch_status_kind: string | null;
  referral_bonus_dispatch_status_raw: unknown;
  referral_bonus_dispatch_outcome: string | null;
  referral_bonus_dispatch_settled_at: string | null;
  referral_bonus_dispatch_attempts: number | null;
  referral_bonus_dispatch_last_error: string | null;
  referral_bonus_dispatch_next_attempt_at: string | null;
  referral_bonus_dispatch_percent: string | null;
  legacy_point_reconciliation_status: string | null;
  legacy_point_reconciliation_version: number | null;
  legacy_point_payout_key: string | null;
  legacy_point_amount: string | null;
  legacy_point_amount_is_null: boolean | null;
  legacy_point_reconciled_at: string | null;
  legacy_point_completed_at: string | null;
  legacy_point_reversal_key: string | null;
  legacy_point_reversed_at: string | null;
  legacy_point_balance_only: boolean | null;
  purchase_points_held_at: string | null;
  purchase_points_hold_reason: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: unknown;
};

type PgJoinedOfferRow = {
  offer_max_cap: string | null;
  offer_max_cap_kind: string | null;
  offer_max_cap_raw: unknown;
  offer_upsize_max_cap: string | null;
  offer_upsize_max_cap_kind: string | null;
  offer_upsize_max_cap_raw: unknown;
  offer_upsize_max_cap_is_null: boolean | null;
  offer_upsize_start_date: string | null;
  offer_upsize_end_date: string | null;
  offer_upsize_start_time: string | null;
  offer_upsize_end_time: string | null;
  offer_null_keys: string[] | null;
  offer_extra: unknown;
};

const CONVERSION_COLUMNS_ALIASED = pgSql`
  c.id, c.id_kind,
  c.conversion_id::text AS conversion_id, c.conversion_id_kind, c.conversion_id_raw,
  c.provider_conversion_id, c.provider_account,
  c.offer_id::text AS offer_id, c.offer_id_raw,
  c.catalog_offer_id::text AS catalog_offer_id, c.catalog_offer_source,
  c.catalog_max_cap::text AS catalog_max_cap, c.catalog_currency, c.catalog_policy_version,
  c.offer_name, c.market,
  c.merchant_id::text AS merchant_id, c.merchant_id_raw,
  c.source, c.source_kind, c.network_account,
  c.aff_sub1, c.aff_sub2, c.aff_sub3, c.aff_sub4, c.aff_sub5,
  c.tap_id, c.tap_id_raw,
  ${utcCol('c.tap_occurred_at', 'tap_occurred_at')},
  c.tap_partner, c.tap_flow, c.tap_client_platform, c.tap_client_version,
  c.user_id, c.user_id_kind, c.user_id_raw,
  c.merged_from_user_id, c.attribution_source,
  c.activation_event_id, c.activation_event_id_kind, c.activation_event_id_raw,
  c.adv_sub1, c.adv_sub2, c.adv_sub3, c.adv_sub4, c.adv_sub5,
  c.order_number_keys,
  c.conversion_status, c.conversion_status_raw,
  c.partner_status,
  ${utcCol('c.partner_paid_at', 'partner_paid_at')},
  ${utcCol('c.partner_approved_at', 'partner_approved_at')},
  ${utcCol('c.partner_reversal_open_at', 'partner_reversal_open_at')},
  c.partner_reversal_count,
  ${utcCol('c.datetime_conversion', 'datetime_conversion')},
  c.datetime_conversion_kind, c.datetime_conversion_raw,
  c.upsize_window_matched, c.upsize_window_matched_is_null,
  c.upsize_max_cap_snapshot::text AS upsize_max_cap_snapshot,
  ${utcCol('c.upsize_snapshot_at', 'upsize_snapshot_at')},
  c.terms_fee_percent::text AS terms_fee_percent, c.terms_fee_percent_is_null,
  c.terms_max_cap::text AS terms_max_cap,
  c.terms_member_rate::text AS terms_member_rate,
  ${utcCol('c.terms_snapshot_at', 'terms_snapshot_at')},
  c.locked_cashback::text AS locked_cashback, c.locked_cashback_kind, c.locked_cashback_raw,
  c.locked_payout::text AS locked_payout,
  ${utcCol('c.locked_at', 'locked_at')},
  c.affiliate_remarks, c.rejection_reason_type, c.currency,
  c.sale_amount::text AS sale_amount, c.sale_amount_kind, c.sale_amount_raw,
  c.payout::text AS payout, c.payout_kind, c.payout_raw,
  c.base_payout::text AS base_payout,
  c.bonus_payout::text AS bonus_payout,
  c.original_currency,
  c.original_sale_amount::text AS original_sale_amount,
  c.original_payout::text AS original_payout,
  c.original_base_payout::text AS original_base_payout,
  c.original_bonus_payout::text AS original_bonus_payout,
  c.ingest_fx_rate::text AS ingest_fx_rate,
  ${utcCol('c.ingest_fx_at', 'ingest_fx_at')},
  c.ingest_fx_pending, c.ingest_fx_source, c.ingest_fx_bot_day, c.ingest_fx_last_good,
  c.raw,
  c.add_point, c.add_point_raw,
  c.flagged, c.flagged_kind, c.flagged_raw,
  c.flag_reason, c.flag_reason_kind, c.flag_reason_raw,
  c.admin_flag_reason,
  c.flag_source, c.flag_source_kind, c.flag_source_raw,
  c.admin_flag_reason_flagged,
  c.hold_release, c.hold_keep,
  ${utcCol('c.programme_cashback_held_at', 'programme_cashback_held_at')},
  ${utcCol('c.cap_currency_held_at', 'cap_currency_held_at')},
  c.lifecycle_transition_version::text AS lifecycle_transition_version,
  c.lifecycle_transition_id,
  ${utcCol('c.lifecycle_occurred_at', 'lifecycle_occurred_at')},
  c.lifecycle_ordering_key, c.lifecycle_payload_hash,
  c.quest_synthetic_reward, c.reward_idempotency_key, c.reward_idempotency_effect_hash,
  c.reward_idempotency_actor_id, c.admin_manual_effect_hash, c.quest_payout_key,
  c.referral_bonus_payout_key, c.referral_bonus_payout_key_kind, c.referral_bonus_payout_key_raw,
  c.referral_bonus_source_conversion_id::text AS referral_bonus_source_conversion_id,
  c.referral_bonus_source_conversion_id_kind, c.referral_bonus_source_conversion_id_raw,
  ${utcCol('c.referral_bonus_settled_at', 'referral_bonus_settled_at')},
  c.referral_bonus_void_reason,
  ${utcCol('c.referral_bonus_slot_freed_at', 'referral_bonus_slot_freed_at')},
  ${utcCol('c.referral_bonus_reversal_open_at', 'referral_bonus_reversal_open_at')},
  c.referral_bonus_reversal_count,
  ${utcCol('c.referral_bonus_reversal_final_at', 'referral_bonus_reversal_final_at')},
  c.referral_bonus_dispatch_status, c.referral_bonus_dispatch_status_kind, c.referral_bonus_dispatch_status_raw,
  c.referral_bonus_dispatch_outcome,
  ${utcCol('c.referral_bonus_dispatch_settled_at', 'referral_bonus_dispatch_settled_at')},
  c.referral_bonus_dispatch_attempts, c.referral_bonus_dispatch_last_error,
  ${utcCol('c.referral_bonus_dispatch_next_attempt_at', 'referral_bonus_dispatch_next_attempt_at')},
  c.referral_bonus_dispatch_percent::text AS referral_bonus_dispatch_percent,
  c.legacy_point_reconciliation_status, c.legacy_point_reconciliation_version,
  c.legacy_point_payout_key,
  c.legacy_point_amount::text AS legacy_point_amount, c.legacy_point_amount_is_null,
  ${utcCol('c.legacy_point_reconciled_at', 'legacy_point_reconciled_at')},
  ${utcCol('c.legacy_point_completed_at', 'legacy_point_completed_at')},
  c.legacy_point_reversal_key,
  ${utcCol('c.legacy_point_reversed_at', 'legacy_point_reversed_at')},
  c.legacy_point_balance_only,
  ${utcCol('c.purchase_points_held_at', 'purchase_points_held_at')},
  c.purchase_points_hold_reason,
  ${utcCol('c.created_at', 'created_at')}, c.created_at_kind, c.created_at_raw,
  ${utcCol('c.updated_at', 'updated_at')}, c.updated_at_kind, c.updated_at_raw,
  c.stored_null_keys, c.stored_absent_keys, c.extra
`;

function decodeFullConversionRow(
  row: PgConversionFullRow,
): Record<string, unknown> {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: row.id_kind === 'string' ? row.id : new Types.ObjectId(row.id),
  };

  const setIfPresent = (key: string, value: unknown, explicitNull = false) => {
    if (absent.has(key)) return;
    if (nulls.has(key) || explicitNull) {
      out[key] = null;
      return;
    }
    if (value !== undefined && value !== null) {
      out[key] = value;
    }
  };

  setIfPresent(
    'conversion_id',
    row.conversion_id_kind === 'string' && row.conversion_id_raw !== undefined
      ? row.conversion_id_raw
      : decodeNumericValue(row.conversion_id),
    row.conversion_id_kind === 'null',
  );
  setIfPresent('provider_conversion_id', row.provider_conversion_id);
  setIfPresent('provider_account', row.provider_account);
  setIfPresent(
    'offer_id',
    row.offer_id_raw !== null && row.offer_id_raw !== undefined
      ? row.offer_id_raw
      : decodeNumericValue(row.offer_id),
  );
  setIfPresent('catalog_offer_id', decodeNumericValue(row.catalog_offer_id));
  setIfPresent('catalog_offer_source', row.catalog_offer_source);
  setIfPresent('catalog_max_cap', decodeNumericValue(row.catalog_max_cap));
  setIfPresent('catalog_currency', row.catalog_currency);
  setIfPresent('catalog_policy_version', row.catalog_policy_version);
  setIfPresent('offer_name', row.offer_name);
  setIfPresent('market', row.market);
  setIfPresent(
    'merchant_id',
    row.merchant_id_raw !== null && row.merchant_id_raw !== undefined
      ? row.merchant_id_raw
      : decodeNumericValue(row.merchant_id),
  );
  setIfPresent('source', row.source, row.source_kind === 'null');
  setIfPresent('network_account', row.network_account);
  setIfPresent('aff_sub1', row.aff_sub1);
  setIfPresent('aff_sub2', row.aff_sub2);
  setIfPresent('aff_sub3', row.aff_sub3);
  setIfPresent('aff_sub4', row.aff_sub4);
  setIfPresent('aff_sub5', row.aff_sub5);
  setIfPresent(
    'tap_id',
    row.tap_id_raw !== null && row.tap_id_raw !== undefined
      ? row.tap_id_raw
      : decodeObjectIdValue(row.tap_id),
  );
  setIfPresent('tap_occurred_at', fromUtcIso(row.tap_occurred_at));
  setIfPresent('tap_partner', row.tap_partner);
  setIfPresent('tap_flow', row.tap_flow);
  setIfPresent('tap_client_platform', row.tap_client_platform);
  setIfPresent('tap_client_version', row.tap_client_version);
  setIfPresent(
    'user_id',
    row.user_id_kind === 'string' && row.user_id_raw !== undefined
      ? row.user_id_raw
      : decodeObjectIdValue(row.user_id),
    row.user_id_kind === 'null',
  );
  setIfPresent(
    'merged_from_user_id',
    decodeObjectIdValue(row.merged_from_user_id),
  );
  setIfPresent('attribution_source', row.attribution_source);
  setIfPresent(
    'activation_event_id',
    row.activation_event_id_kind === 'string' &&
      row.activation_event_id_raw !== undefined
      ? row.activation_event_id_raw
      : decodeObjectIdValue(row.activation_event_id),
    row.activation_event_id_kind === 'null',
  );
  setIfPresent('adv_sub1', row.adv_sub1);
  setIfPresent('adv_sub2', row.adv_sub2);
  setIfPresent('adv_sub3', row.adv_sub3);
  setIfPresent('adv_sub4', row.adv_sub4);
  setIfPresent('adv_sub5', row.adv_sub5);
  setIfPresent('order_number_keys', row.order_number_keys);
  setIfPresent(
    'conversion_status',
    row.conversion_status_raw !== null &&
      row.conversion_status_raw !== undefined
      ? row.conversion_status_raw
      : row.conversion_status,
  );
  setIfPresent('partner_status', row.partner_status);
  setIfPresent('partner_paid_at', fromUtcIso(row.partner_paid_at));
  setIfPresent('partner_approved_at', fromUtcIso(row.partner_approved_at));
  setIfPresent(
    'partner_reversal_open_at',
    fromUtcIso(row.partner_reversal_open_at),
  );
  setIfPresent('partner_reversal_count', row.partner_reversal_count);
  setIfPresent(
    'datetime_conversion',
    decodeDateColumn(
      row.datetime_conversion,
      row.datetime_conversion_kind,
      row.datetime_conversion_raw,
    ),
    row.datetime_conversion_kind === 'null',
  );
  setIfPresent(
    'upsize_window_matched',
    row.upsize_window_matched,
    Boolean(row.upsize_window_matched_is_null),
  );
  setIfPresent(
    'upsize_max_cap_snapshot',
    decodeNumericValue(row.upsize_max_cap_snapshot),
  );
  setIfPresent('upsize_snapshot_at', fromUtcIso(row.upsize_snapshot_at));
  setIfPresent(
    'terms_fee_percent',
    decodeNumericValue(row.terms_fee_percent),
    Boolean(row.terms_fee_percent_is_null),
  );
  setIfPresent('terms_max_cap', decodeNumericValue(row.terms_max_cap));
  setIfPresent('terms_member_rate', decodeNumericValue(row.terms_member_rate));
  setIfPresent('terms_snapshot_at', fromUtcIso(row.terms_snapshot_at));
  setIfPresent(
    'locked_cashback',
    row.locked_cashback_raw !== null && row.locked_cashback_raw !== undefined
      ? row.locked_cashback_raw
      : decodeNumericValue(row.locked_cashback),
    row.locked_cashback_kind === 'null',
  );
  setIfPresent('locked_payout', decodeNumericValue(row.locked_payout));
  setIfPresent('locked_at', fromUtcIso(row.locked_at));
  setIfPresent('affiliate_remarks', row.affiliate_remarks);
  setIfPresent('rejection_reason_type', row.rejection_reason_type);
  setIfPresent('currency', row.currency);
  setIfPresent(
    'sale_amount',
    row.sale_amount_raw !== null && row.sale_amount_raw !== undefined
      ? row.sale_amount_raw
      : decodeNumericValue(row.sale_amount),
    row.sale_amount_kind === 'null',
  );
  setIfPresent(
    'payout',
    row.payout_raw !== null && row.payout_raw !== undefined
      ? row.payout_raw
      : decodeNumericValue(row.payout),
    row.payout_kind === 'null',
  );
  setIfPresent('base_payout', decodeNumericValue(row.base_payout));
  setIfPresent('bonus_payout', decodeNumericValue(row.bonus_payout));
  setIfPresent('original_currency', row.original_currency);
  setIfPresent(
    'original_sale_amount',
    decodeNumericValue(row.original_sale_amount),
  );
  setIfPresent('original_payout', decodeNumericValue(row.original_payout));
  setIfPresent(
    'original_base_payout',
    decodeNumericValue(row.original_base_payout),
  );
  setIfPresent(
    'original_bonus_payout',
    decodeNumericValue(row.original_bonus_payout),
  );
  setIfPresent('ingest_fx_rate', decodeNumericValue(row.ingest_fx_rate));
  setIfPresent('ingest_fx_at', fromUtcIso(row.ingest_fx_at));
  setIfPresent('ingest_fx_pending', row.ingest_fx_pending);
  setIfPresent('ingest_fx_source', row.ingest_fx_source);
  setIfPresent('ingest_fx_bot_day', row.ingest_fx_bot_day);
  setIfPresent('ingest_fx_last_good', row.ingest_fx_last_good);
  if (!absent.has('raw')) {
    if (nulls.has('raw')) out.raw = null;
    else if (row.raw !== null && row.raw !== undefined) {
      out.raw = decodeJsonExtraValue(row.raw);
    }
  }
  setIfPresent(
    'add_point',
    row.add_point_raw !== null && row.add_point_raw !== undefined
      ? row.add_point_raw
      : row.add_point,
  );
  setIfPresent(
    'flagged',
    row.flagged_raw !== null && row.flagged_raw !== undefined
      ? row.flagged_raw
      : row.flagged,
    row.flagged_kind === 'null',
  );
  setIfPresent(
    'flag_reason',
    row.flag_reason_raw !== null && row.flag_reason_raw !== undefined
      ? row.flag_reason_raw
      : row.flag_reason,
    row.flag_reason_kind === 'null',
  );
  setIfPresent('admin_flag_reason', row.admin_flag_reason);
  setIfPresent(
    'flag_source',
    row.flag_source_raw !== null && row.flag_source_raw !== undefined
      ? row.flag_source_raw
      : row.flag_source,
    row.flag_source_kind === 'null',
  );
  setIfPresent('admin_flag_reason_flagged', row.admin_flag_reason_flagged);
  if (!absent.has('hold_release') && row.hold_release !== null) {
    out.hold_release = decodeJsonExtraValue(row.hold_release);
  }
  if (!absent.has('hold_keep') && row.hold_keep !== null) {
    out.hold_keep = decodeJsonExtraValue(row.hold_keep);
  }
  setIfPresent(
    'programme_cashback_held_at',
    fromUtcIso(row.programme_cashback_held_at),
  );
  setIfPresent('cap_currency_held_at', fromUtcIso(row.cap_currency_held_at));
  setIfPresent(
    'lifecycle_transition_version',
    decodeNumericValue(row.lifecycle_transition_version),
  );
  setIfPresent('lifecycle_transition_id', row.lifecycle_transition_id);
  setIfPresent('lifecycle_occurred_at', fromUtcIso(row.lifecycle_occurred_at));
  setIfPresent('lifecycle_ordering_key', row.lifecycle_ordering_key);
  setIfPresent('lifecycle_payload_hash', row.lifecycle_payload_hash);
  setIfPresent('quest_synthetic_reward', row.quest_synthetic_reward);
  setIfPresent('reward_idempotency_key', row.reward_idempotency_key);
  setIfPresent(
    'reward_idempotency_effect_hash',
    row.reward_idempotency_effect_hash,
  );
  setIfPresent('reward_idempotency_actor_id', row.reward_idempotency_actor_id);
  setIfPresent('admin_manual_effect_hash', row.admin_manual_effect_hash);
  setIfPresent('quest_payout_key', row.quest_payout_key);
  setIfPresent(
    'referral_bonus_payout_key',
    row.referral_bonus_payout_key_kind === 'raw' &&
      row.referral_bonus_payout_key_raw !== undefined
      ? row.referral_bonus_payout_key_raw
      : row.referral_bonus_payout_key,
    row.referral_bonus_payout_key_kind === 'null',
  );
  setIfPresent(
    'referral_bonus_source_conversion_id',
    row.referral_bonus_source_conversion_id_kind === 'raw' &&
      row.referral_bonus_source_conversion_id_raw !== undefined
      ? row.referral_bonus_source_conversion_id_raw
      : decodeNumericValue(row.referral_bonus_source_conversion_id),
    row.referral_bonus_source_conversion_id_kind === 'null',
  );
  setIfPresent(
    'referral_bonus_settled_at',
    fromUtcIso(row.referral_bonus_settled_at),
  );
  setIfPresent('referral_bonus_void_reason', row.referral_bonus_void_reason);
  setIfPresent(
    'referral_bonus_slot_freed_at',
    fromUtcIso(row.referral_bonus_slot_freed_at),
  );
  setIfPresent(
    'referral_bonus_reversal_open_at',
    fromUtcIso(row.referral_bonus_reversal_open_at),
  );
  setIfPresent(
    'referral_bonus_reversal_count',
    row.referral_bonus_reversal_count,
  );
  setIfPresent(
    'referral_bonus_reversal_final_at',
    fromUtcIso(row.referral_bonus_reversal_final_at),
  );
  setIfPresent(
    'referral_bonus_dispatch_status',
    row.referral_bonus_dispatch_status_kind === 'raw' &&
      row.referral_bonus_dispatch_status_raw !== undefined
      ? row.referral_bonus_dispatch_status_raw
      : row.referral_bonus_dispatch_status,
    row.referral_bonus_dispatch_status_kind === 'null',
  );
  setIfPresent(
    'referral_bonus_dispatch_outcome',
    row.referral_bonus_dispatch_outcome,
  );
  setIfPresent(
    'referral_bonus_dispatch_settled_at',
    fromUtcIso(row.referral_bonus_dispatch_settled_at),
  );
  setIfPresent(
    'referral_bonus_dispatch_attempts',
    row.referral_bonus_dispatch_attempts,
  );
  setIfPresent(
    'referral_bonus_dispatch_last_error',
    row.referral_bonus_dispatch_last_error,
  );
  setIfPresent(
    'referral_bonus_dispatch_next_attempt_at',
    fromUtcIso(row.referral_bonus_dispatch_next_attempt_at),
  );
  setIfPresent(
    'referral_bonus_dispatch_percent',
    decodeNumericValue(row.referral_bonus_dispatch_percent),
  );
  setIfPresent(
    'legacy_point_reconciliation_status',
    row.legacy_point_reconciliation_status,
  );
  setIfPresent(
    'legacy_point_reconciliation_version',
    row.legacy_point_reconciliation_version,
  );
  setIfPresent('legacy_point_payout_key', row.legacy_point_payout_key);
  setIfPresent(
    'legacy_point_amount',
    decodeNumericValue(row.legacy_point_amount),
    Boolean(row.legacy_point_amount_is_null),
  );
  setIfPresent(
    'legacy_point_reconciled_at',
    fromUtcIso(row.legacy_point_reconciled_at),
  );
  setIfPresent(
    'legacy_point_completed_at',
    fromUtcIso(row.legacy_point_completed_at),
  );
  setIfPresent('legacy_point_reversal_key', row.legacy_point_reversal_key);
  setIfPresent(
    'legacy_point_reversed_at',
    fromUtcIso(row.legacy_point_reversed_at),
  );
  setIfPresent('legacy_point_balance_only', row.legacy_point_balance_only);
  setIfPresent(
    'purchase_points_held_at',
    fromUtcIso(row.purchase_points_held_at),
  );
  setIfPresent('purchase_points_hold_reason', row.purchase_points_hold_reason);
  setIfPresent(
    'createdAt',
    decodeDateColumn(row.created_at, row.created_at_kind, row.created_at_raw),
    row.created_at_kind === 'null',
  );
  setIfPresent(
    'updatedAt',
    decodeDateColumn(row.updated_at, row.updated_at_kind, row.updated_at_raw),
    row.updated_at_kind === 'null',
  );

  if (isPlainObject(row.extra)) {
    for (const [k, v] of Object.entries(row.extra)) {
      if (!absent.has(k) && !(k in out)) {
        out[k] = decodeJsonExtraValue(v);
      }
    }
  }
  return out;
}

function decodeOfferJoin(
  row: PgJoinedOfferRow,
): Record<string, unknown> | undefined {
  const nulls = new Set(row.offer_null_keys ?? []);
  const extra = isPlainObject(row.offer_extra) ? row.offer_extra : {};
  const maxCapIsNull =
    nulls.has('max_cap') || row.offer_max_cap_kind === 'null';
  const hasMaxCap =
    row.offer_max_cap !== null ||
    row.offer_max_cap_raw !== null ||
    maxCapIsNull ||
    'max_cap' in extra;
  const upsizeMaxCapIsNull =
    Boolean(row.offer_upsize_max_cap_is_null) ||
    nulls.has('upsize_max_cap') ||
    row.offer_upsize_max_cap_kind === 'null';
  const hasUpsizeRaw =
    row.offer_upsize_max_cap_raw !== null &&
    row.offer_upsize_max_cap_raw !== undefined;
  const hasUpsize =
    row.offer_upsize_max_cap !== null ||
    upsizeMaxCapIsNull ||
    hasUpsizeRaw ||
    'upsize_max_cap' in extra ||
    row.offer_upsize_start_date !== null ||
    row.offer_upsize_end_date !== null ||
    row.offer_upsize_start_time !== null ||
    row.offer_upsize_end_time !== null;
  if (!hasMaxCap && !hasUpsize) return undefined;

  const out: Record<string, unknown> = {};
  if (maxCapIsNull) out.max_cap = null;
  else if (
    row.offer_max_cap_raw !== null &&
    row.offer_max_cap_raw !== undefined
  ) {
    out.max_cap = row.offer_max_cap_raw;
  } else if (row.offer_max_cap !== null) {
    out.max_cap = decodeNumericValue(row.offer_max_cap);
  } else if ('max_cap' in extra) {
    out.max_cap = decodeJsonExtraValue(extra.max_cap);
  }

  if (upsizeMaxCapIsNull) out.upsize_max_cap = null;
  else if (
    row.offer_upsize_max_cap_kind === 'raw' &&
    row.offer_upsize_max_cap_raw !== null &&
    row.offer_upsize_max_cap_raw !== undefined
  ) {
    out.upsize_max_cap = row.offer_upsize_max_cap_raw;
  } else if (hasUpsizeRaw) {
    out.upsize_max_cap = row.offer_upsize_max_cap_raw;
  } else if (row.offer_upsize_max_cap !== null) {
    out.upsize_max_cap = decodeNumericValue(row.offer_upsize_max_cap);
  } else if ('upsize_max_cap' in extra) {
    out.upsize_max_cap = decodeJsonExtraValue(extra.upsize_max_cap);
  }
  if (row.offer_upsize_start_date !== null) {
    out.upsize_start_date = row.offer_upsize_start_date;
  }
  if (row.offer_upsize_end_date !== null) {
    out.upsize_end_date = row.offer_upsize_end_date;
  }
  if (row.offer_upsize_start_time !== null) {
    out.upsize_start_time = row.offer_upsize_start_time;
  }
  if (row.offer_upsize_end_time !== null) {
    out.upsize_end_time = row.offer_upsize_end_time;
  }
  return out;
}

function resolvePayoutAndPolicy(
  conv: Record<string, unknown>,
  offer: Record<string, unknown> | undefined,
  fee: ConversionListFee,
  maxCapEnforceFrom: Date,
  upsizeEnforceFrom: Date | null,
): { payoutNew: unknown; catalog_policy_resolved: boolean } {
  const rawPayout = conv.payout;
  const payoutNum =
    typeof rawPayout === 'number' ? rawPayout : Number(rawPayout);
  let payoutNew: unknown;

  if (isFeeExemptConversion(conv)) {
    payoutNew = rawPayout;
  } else {
    const locked = lockedCashbackOf(conv);
    if (locked !== null) {
      payoutNew = locked;
    } else {
      const terms = storedPurchaseTerms(conv, fee.max_cap);
      if (terms !== null) {
        payoutNew = purchaseTermsNet(
          Number.isFinite(payoutNum) ? payoutNum : 0,
          terms,
        );
      } else {
        const offCap = offCapOf(fee.max_cap);
        let configuredMaxCap: number | null;
        if (isManualCatalogConversion(conv)) {
          const snap = conv.catalog_max_cap;
          if (typeof snap === 'number' && Number.isFinite(snap)) {
            configuredMaxCap = snap > 0 ? snap : offCap;
          } else {
            configuredMaxCap = null;
          }
        } else {
          const upsizeCap = resolveConversionUpsizeMaxCap({
            conversion: conv,
            offer,
            enforceFrom: upsizeEnforceFrom,
          });
          if (upsizeCap !== null) {
            configuredMaxCap = upsizeCap;
          } else if (
            typeof offer?.max_cap === 'number' &&
            Number.isFinite(offer.max_cap)
          ) {
            configuredMaxCap = offer.max_cap > 0 ? offer.max_cap : offCap;
          } else {
            configuredMaxCap = fee.max_cap;
          }
        }

        const effectiveCap = effectiveMaxCap({
          datetimeConversion: conv.datetime_conversion as Date | undefined,
          firstStoredAt: conv.createdAt as Date | undefined,
          cutoff: maxCapEnforceFrom,
          offerMaxCap: configuredMaxCap,
          feeMaxCap: fee.max_cap,
        });

        if (configuredMaxCap === null && Number.isFinite(effectiveCap)) {
          // Matches Mongo's `$cond: [{ $gt: [payoutAfterFee, null] }, null, payoutAfterFee]`.
          payoutNew = null;
        } else {
          payoutNew = cappedConversionNet(
            Number.isFinite(payoutNum) ? payoutNum : 0,
            fee.system,
            effectiveCap,
          );
        }
      }
    }
  }

  let catalogPolicyResolved = true;
  if (isManualCatalogConversion(conv)) {
    const cap = conv.catalog_max_cap;
    const pv = conv.catalog_policy_version;
    const expectedCurrency = String(
      conv.original_currency ?? conv.currency ?? 'THB',
    ).toUpperCase();
    catalogPolicyResolved =
      typeof cap === 'number' &&
      Number.isFinite(cap) &&
      cap >= 0 &&
      typeof pv === 'number' &&
      pv > 0 &&
      conv.catalog_currency === expectedCurrency;
  }

  return { payoutNew, catalog_policy_resolved: catalogPolicyResolved };
}

const PAGE_PROJECT_KEYS = [
  'conversion_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'affiliate_remarks',
  'base_payout',
  'bonus_payout',
  'conversion_status',
  'flag_reason',
  'currency',
  'datetime_conversion',
  'merchant_id',
  'offer_id',
  'offer_name',
  'payout',
  'sale_amount',
  'market',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'ingest_fx_at',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'add_point',
  '_id',
] as const;

const EXPORT_PROJECT_KEYS = [
  'conversion_id',
  'datetime_conversion',
  'offer_name',
  'offer_id',
  'merchant_id',
  'market',
  'aff_sub1',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'currency',
  'sale_amount',
  'payout',
  'conversion_status',
] as const;

export class PostgresAdminConversionAdapter extends AdminConversionPort {
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(
    private readonly connection: PgPoolConnection,
    schema?: string,
  ) {
    super();
    this.conversionsTable = pgTable('conversions', schema);
    this.offersTable = pgTable('offers', schema);
    this.usersTable = pgTable('users', schema);
  }

  private async offerJoinQuery(
    filter: ConversionFilter,
    limit: number,
    skip?: number,
  ): Promise<(PgConversionFullRow & PgJoinedOfferRow)[]> {
    const whereSql = compileMongoFilterToPg(filter, ALIASED_FIELDS, {
      schemaCast: false,
    });
    const limitSql =
      skip !== undefined
        ? pgSql`LIMIT ${limit} OFFSET ${skip}`
        : pgSql`LIMIT ${limit}`;
    return toPgPoolExecutor(this.connection).query<
      PgConversionFullRow & PgJoinedOfferRow
    >(pgSql`
      SELECT ${CONVERSION_COLUMNS_ALIASED},
        o.max_cap::text AS offer_max_cap,
        o.max_cap_kind AS offer_max_cap_kind,
        o.max_cap_raw AS offer_max_cap_raw,
        o.upsize_max_cap::text AS offer_upsize_max_cap,
        o.upsize_max_cap_kind AS offer_upsize_max_cap_kind,
        o.upsize_max_cap_raw AS offer_upsize_max_cap_raw,
        o.upsize_max_cap_is_null AS offer_upsize_max_cap_is_null,
        o.upsize_start_date AS offer_upsize_start_date,
        o.upsize_end_date AS offer_upsize_end_date,
        o.upsize_start_time AS offer_upsize_start_time,
        o.upsize_end_time AS offer_upsize_end_time,
        o.stored_null_keys AS offer_null_keys,
        o.extra AS offer_extra
      FROM ${this.conversionsTable} c
      LEFT JOIN LATERAL (
        SELECT o.max_cap, o.max_cap_kind, o.max_cap_raw,
          o.upsize_max_cap, o.upsize_max_cap_kind, o.upsize_max_cap_raw,
          o.upsize_max_cap_is_null,
          o.upsize_start_date, o.upsize_end_date, o.upsize_start_time, o.upsize_end_time,
          o.stored_null_keys, o.extra
        FROM ${this.offersTable} o
        WHERE o.offer_id = COALESCE(c.catalog_offer_id, c.offer_id)
          AND COALESCE(o.offer_id_kind, 'number') = 'number'
          AND COALESCE(o.source, 'involve') = COALESCE(c.catalog_offer_source, COALESCE(c.source, 'involve'))
        ORDER BY o.seq ASC NULLS LAST, o.id ASC
        LIMIT 1
      ) o ON TRUE
      WHERE ${whereSql}
      ORDER BY c.datetime_conversion DESC NULLS LAST, c.seq DESC NULLS LAST, c.id ASC
      ${limitSql}
    `);
  }

  async conversionPage(
    filter: ConversionFilter,
    page: ConversionPaging,
    fee: ConversionListFee,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionRow[]> {
    const rows = await this.offerJoinQuery(filter, page.limit, page.skip);
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    const upsizeEnforceFrom = upsizeMaxCapEnforceFromEnv();
    const paidOnlySpec = paidOnlyFrom ? adminPaidOnlyFactsProjection() : null;
    const paidOnlyKey = paidOnlySpec ? Object.keys(paidOnlySpec)[0] : null;
    const reversalSpec = adminPartnerReversalProjection();
    const reversalKey = Object.keys(reversalSpec)[0];

    return rows.map((sqlRow) => {
      const full = decodeFullConversionRow(sqlRow);
      const offer = decodeOfferJoin(sqlRow);
      const { payoutNew, catalog_policy_resolved } = resolvePayoutAndPolicy(
        full,
        offer,
        fee,
        maxCapEnforceFrom,
        upsizeEnforceFrom,
      );

      const projected: Record<string, unknown> = {};
      for (const key of PAGE_PROJECT_KEYS) {
        if (key in full && full[key] !== undefined) {
          projected[key] = full[key];
        }
      }
      if (isPlainObject(full.raw)) {
        if ('original_conversion_status' in full.raw) {
          projected.original_conversion_status =
            full.raw.original_conversion_status;
        }
        if ('release_refused_reason' in full.raw) {
          projected.release_refused_reason = full.raw.release_refused_reason;
        }
      }
      projected.payoutNew = payoutNew;
      projected.catalog_policy_resolved = catalog_policy_resolved;

      if (paidOnlyKey) {
        const facts: Record<string, unknown> = {};
        for (const f of [
          'conversion_status',
          'source',
          'offer_name',
          'quest_synthetic_reward',
          'datetime_conversion',
          'partner_status',
          'partner_paid_at',
          'partner_approved_at',
          'partner_reversal_open_at',
        ]) {
          if (f in full && full[f] !== undefined) facts[f] = full[f];
        }
        projected[paidOnlyKey] = facts;
      }

      if (
        'partner_reversal_open_at' in full &&
        full.partner_reversal_open_at !== undefined
      ) {
        projected[reversalKey] = full.partner_reversal_open_at;
      }

      return projected;
    });
  }

  async countConversions(filter: ConversionFilter): Promise<number> {
    const whereSql = compileMongoFilterToPg(filter, UNALIASED_FIELDS, {
      schemaCast: false,
    });
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      count: number;
    }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.conversionsTable}
      WHERE ${whereSql}
    `);
    return row?.count ?? 0;
  }

  async countConversionsInFrame(
    filter: ConversionFilter,
    maxTimeMS: number,
  ): Promise<number> {
    const whereSql = compileMongoFilterToPg(filter, UNALIASED_FIELDS, {
      schemaCast: false,
    });
    return runWithOptionalTimeout(this.connection, maxTimeMS, async (exec) => {
      const row = await exec.queryOne<{ count: number }>(pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.conversionsTable}
        WHERE ${whereSql}
      `);
      return row?.count ?? 0;
    });
  }

  async conversionExportRows(
    filter: ConversionFilter,
    limit: number,
    fee: ConversionListFee,
  ): Promise<ConversionExportRow[]> {
    const rows = await this.offerJoinQuery(filter, limit);
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    const upsizeEnforceFrom = upsizeMaxCapEnforceFromEnv();

    return rows.map((sqlRow) => {
      const full = decodeFullConversionRow(sqlRow);
      const offer = decodeOfferJoin(sqlRow);
      const { payoutNew } = resolvePayoutAndPolicy(
        full,
        offer,
        fee,
        maxCapEnforceFrom,
        upsizeEnforceFrom,
      );
      const out: Record<string, unknown> = {};
      for (const key of EXPORT_PROJECT_KEYS) {
        if (key in full && full[key] !== undefined) {
          out[key] = full[key];
        }
      }
      out.payoutNew = payoutNew;
      return out as ConversionExportRow;
    });
  }

  async findConversionsByIds(
    filter: ConversionFilter,
  ): Promise<ConversionRow[]> {
    const whereSql = compileMongoFilterToPg(filter, ALIASED_FIELDS, {
      schemaCast: true,
    });
    const rows = await toPgPoolExecutor(
      this.connection,
    ).query<PgConversionFullRow>(
      pgSql`
        SELECT ${CONVERSION_COLUMNS_ALIASED}
        FROM ${this.conversionsTable} c
        WHERE ${whereSql}
        ORDER BY c.datetime_conversion DESC NULLS LAST, c.seq DESC NULLS LAST, c.id ASC
      `,
    );
    return rows.map(decodeFullConversionRow);
  }

  async createdConversionPage(
    filter: ConversionFilter,
    page: ConversionPaging,
  ): Promise<ConversionRow[]> {
    const whereSql = compileMongoFilterToPg(filter, ALIASED_FIELDS, {
      schemaCast: true,
    });
    const rows = await toPgPoolExecutor(
      this.connection,
    ).query<PgConversionFullRow>(
      pgSql`
        SELECT ${CONVERSION_COLUMNS_ALIASED}
        FROM ${this.conversionsTable} c
        WHERE ${whereSql}
        ORDER BY c.datetime_conversion DESC NULLS LAST, c.seq DESC NULLS LAST, c.id ASC
        LIMIT ${page.limit} OFFSET ${page.skip}
      `,
    );
    return rows.map((row) => {
      const decoded = decodeFullConversionRow(row);
      delete decoded.raw;
      return decoded;
    });
  }

  async countCreatedConversions(filter: ConversionFilter): Promise<number> {
    const whereSql = compileMongoFilterToPg(filter, UNALIASED_FIELDS, {
      schemaCast: true,
    });
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      count: number;
    }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.conversionsTable}
      WHERE ${whereSql}
    `);
    return row?.count ?? 0;
  }

  async storedInvolveMarket(
    conversionId: number,
  ): Promise<StoredConversionMarket | null> {
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      market: string | null;
      stored_null_keys: string[] | null;
      stored_absent_keys: string[] | null;
    }>(pgSql`
      SELECT market, stored_null_keys, stored_absent_keys
      FROM ${this.conversionsTable}
      WHERE conversion_id = ${String(conversionId)}::bigint
        AND COALESCE(conversion_id_kind, 'number') = 'number'
        AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
        AND (source = 'involve' OR source IS NULL)
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    if (!row) return null;
    const absent = new Set(row.stored_absent_keys ?? []);
    const nulls = new Set(row.stored_null_keys ?? []);
    if (absent.has('market')) return {};
    if (nulls.has('market')) return { market: null };
    if (row.market === null) return {};
    return { market: row.market };
  }

  async findConversionByConversionId(
    conversionId: string,
  ): Promise<ConversionRow | null> {
    const trimmed = conversionId.trim();
    const numericId = Number(trimmed);
    if (
      trimmed === '' ||
      !Number.isFinite(numericId) ||
      !Number.isSafeInteger(numericId)
    ) {
      throw castError('Number', 'conversion_id', conversionId);
    }
    const row = await toPgPoolExecutor(this.connection)
      .queryOne<PgConversionFullRow>(pgSql`
      SELECT ${CONVERSION_COLUMNS_ALIASED}
      FROM ${this.conversionsTable} c
      WHERE c.conversion_id = ${String(numericId)}::bigint
        AND COALESCE(c.conversion_id_kind, 'number') = 'number'
        AND NOT ('conversion_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
      ORDER BY c.seq ASC NULLS LAST, c.id ASC
      LIMIT 1
    `);
    return row ? decodeFullConversionRow(row) : null;
  }

  async findInvolveConversionMember(
    userId: Types.ObjectId,
  ): Promise<InvolveConversionMember | null> {
    const idHex = requireObjectIdHex(userId, '_id');
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      id: string;
      username: string | null;
      username_kind: string | null;
      username_raw: unknown;
      email: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(pgSql`
      SELECT id, username, username_kind, username_raw, email, stored_null_keys, extra
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const extra = isPlainObject(row.extra) ? row.extra : {};
    const out: { _id: unknown; username?: unknown; email?: unknown } = {
      _id: new Types.ObjectId(row.id),
    };

    if (nulls.has('username')) {
      out.username = null;
    } else if (
      row.username_kind === 'number' &&
      row.username_raw !== null &&
      row.username_raw !== undefined
    ) {
      out.username = String(row.username_raw);
    } else if (row.username !== null) {
      out.username = String(row.username);
    }

    if (nulls.has('email')) {
      out.email = null;
    } else if (typeof extra.email === 'number') {
      out.email = String(extra.email);
    } else if (row.email !== null) {
      out.email = String(row.email);
    }

    return out;
  }

  async findMemberForManualConversion(
    userId: string,
  ): Promise<StoredMemberRow | null> {
    if (!HEX_24.test(userId)) {
      throw castError('ObjectId', '_id', userId);
    }
    const idHex = userId.toLowerCase();
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      id: string;
      id_firebase: string;
      email: string | null;
      username: string | null;
      username_kind: string | null;
      username_raw: unknown;
      country: string | null;
      market: string | null;
      locale: string | null;
      disabled: boolean | null;
      disabled_text: string | null;
      wallet_frozen: boolean | null;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      updated_at: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(pgSql`
      SELECT id, id_firebase, email, username, username_kind, username_raw,
        country, market, locale, disabled, disabled_text, wallet_frozen,
        merged_into_user_id, merged_into_user_id_raw,
        ${utcCol('created_at')}, created_at_kind, created_at_raw,
        ${utcCol('updated_at')},
        stored_null_keys, extra
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
      id_firebase: row.id_firebase,
    };

    const setVal = (k: string, v: unknown) => {
      if (nulls.has(k)) out[k] = null;
      else if (v !== null && v !== undefined) out[k] = v;
    };

    if (nulls.has('username')) {
      out.username = null;
    } else if (
      row.username_kind === 'number' &&
      row.username_raw !== null &&
      row.username_raw !== undefined
    ) {
      out.username = row.username_raw;
    } else if (row.username !== null) {
      out.username = row.username;
    }

    setVal('email', row.email);
    setVal('country', row.country);
    setVal('market', row.market);
    setVal('locale', row.locale);
    setVal(
      'disabled',
      row.disabled_text !== null ? row.disabled_text : row.disabled,
    );
    setVal('wallet_frozen', row.wallet_frozen);
    setVal(
      'merged_into_user_id',
      row.merged_into_user_id !== null
        ? decodeObjectIdValue(row.merged_into_user_id)
        : row.merged_into_user_id_raw !== null &&
            row.merged_into_user_id_raw !== undefined
          ? row.merged_into_user_id_raw
          : undefined,
    );
    setVal(
      'createdAt',
      decodeDateColumn(row.created_at, row.created_at_kind, row.created_at_raw),
    );
    setVal('updatedAt', fromUtcIso(row.updated_at));

    if (isPlainObject(row.extra)) {
      for (const [k, v] of Object.entries(row.extra)) {
        if (!(k in out)) {
          out[k] = decodeJsonExtraValue(v);
        }
      }
    }
    return out;
  }

  private async findOfferBySource(
    offerId: number,
    sourceMode: 'involve' | 'legacy',
  ): Promise<ManualConversionOffer | null> {
    const sourceFilter =
      sourceMode === 'involve'
        ? pgSql`source = 'involve'`
        : pgSql`source IS NULL AND COALESCE(source_kind, '') <> 'null' AND NOT ('source' = ANY(COALESCE(stored_null_keys, '{}'::text[])))`;

    const row = await toPgPoolExecutor(this.connection).queryOne<{
      id: string;
      offer_name: string | null;
      merchant_id: string | null;
      currency: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(pgSql`
      SELECT id, offer_name, merchant_id::text AS merchant_id, currency, stored_null_keys, extra
      FROM ${this.offersTable}
      WHERE offer_id = ${String(offerId)}::bigint
        AND COALESCE(offer_id_kind, 'number') = 'number'
        AND ${sourceFilter}
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const extra = isPlainObject(row.extra) ? row.extra : {};
    const out: { _id: Types.ObjectId; [k: string]: unknown } = {
      _id: new Types.ObjectId(row.id),
    };
    if (nulls.has('offer_name')) out.offer_name = null;
    else if (row.offer_name !== null) out.offer_name = row.offer_name;

    if (nulls.has('merchant_id')) out.merchant_id = null;
    else if ('merchant_id' in extra && extra.merchant_id !== undefined) {
      out.merchant_id = extra.merchant_id;
    } else if (row.merchant_id !== null) {
      out.merchant_id = decodeNumericValue(row.merchant_id);
    }

    if (nulls.has('currency')) out.currency = null;
    else if (row.currency !== null) out.currency = row.currency;

    return out as ManualConversionOffer;
  }

  async findInvolveOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null> {
    return this.findOfferBySource(offerId, 'involve');
  }

  async findLegacyOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null> {
    return this.findOfferBySource(offerId, 'legacy');
  }

  async findConversionByMerchantOrder(
    merchantId: number,
    orderNumber: string,
  ): Promise<MerchantOrderConversion | null> {
    const row = await toPgPoolExecutor(this.connection).queryOne<{
      id: string;
      conversion_id: string | null;
      conversion_id_kind: string | null;
      conversion_id_raw: unknown;
      conversion_status: string | null;
      stored_absent_keys: string[] | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, conversion_id::text AS conversion_id, conversion_id_kind, conversion_id_raw,
        conversion_status, stored_absent_keys, stored_null_keys
      FROM ${this.conversionsTable}
      WHERE merchant_id = ${String(merchantId)}::bigint
        AND merchant_id_raw IS NULL
        AND NOT ('merchant_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
        AND adv_sub2 = ${orderNumber}
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    if (!row) return null;

    const absent = new Set(row.stored_absent_keys ?? []);
    const nulls = new Set(row.stored_null_keys ?? []);
    const out: { _id: Types.ObjectId; [k: string]: unknown } = {
      _id: new Types.ObjectId(row.id),
    };
    if (!absent.has('conversion_id')) {
      if (nulls.has('conversion_id')) out.conversion_id = null;
      else if (row.conversion_id_kind === 'string') {
        out.conversion_id = row.conversion_id_raw;
      } else if (row.conversion_id !== null) {
        out.conversion_id = decodeNumericValue(row.conversion_id);
      }
    }
    if (!absent.has('conversion_status')) {
      if (nulls.has('conversion_status')) out.conversion_status = null;
      else if (row.conversion_status !== null) {
        out.conversion_status = row.conversion_status;
      }
    }
    return out as MerchantOrderConversion;
  }
}
