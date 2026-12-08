import { Types } from 'mongoose';

import type { LegacyRewardManifest } from 'src/tasks/legacy-reward-manifest';

const ADMIN_PAID_ONLY_FACTS_KEY = 'admin_paid_only';
const ADMIN_PARTNER_REVERSAL_KEY = 'admin_partner_reversal_open_at';

import { isCashbackLockEnabled, lockedCashbackOf } from './cashback-lock';
import { isManualCatalogConversion } from './conversion-offer-identity.util';
import type { FeeRate } from './schemas/feeRate.schema';
import type { WithdrawFeeCouponDocument } from './schemas/withdraw-fee-coupon.schema';
import type { WithdrawDocument } from './schemas/withdraw.schema';
import { isFeeExemptConversion } from './synthetic-payout-conversion';
import {
  resolveConversionUpsizeMaxCap,
  upsizeMaxCapEnforceFromEnv,
} from './upsize-max-cap';
import {
  cappedConversionNet,
  effectiveMaxCap,
  offCapOf,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
} from './withdraw-conversion-cap';

export const UTC_ISO_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const OBJECT_ID_HEX_RE = /^[0-9a-f]{24}$/i;

export function toPgHexId(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: () => string }).toHexString === 'function'
  ) {
    const hex = (value as { toHexString: () => string }).toHexString();
    return OBJECT_ID_HEX_RE.test(hex) ? hex.toLowerCase() : null;
  }
  return null;
}

function pgNumericOrNull(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function serializeExactDecimal(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.trim();
  if (
    typeof value === 'object' &&
    typeof (value as { toString?: () => string }).toString === 'function'
  ) {
    return (value as { toString: () => string }).toString();
  }
  return null;
}

function asPgUtcDate(utcIso: string | null): Date | null {
  if (!utcIso) return null;
  const date = new Date(utcIso);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function asPgInputIso(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }
  return null;
}

export function sanitizeJsonbValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeJsonbValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = sanitizeJsonbValue(v);
    }
    return out;
  }
  return value;
}

export interface FeeRateSqlRow extends Record<string, unknown> {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  store: string | null;
  store_kind: string | null;
  store_raw: string | null;
  minimum_withdraw: string | null;
  minimum_withdraw_kind: string | null;
  minimum_withdraw_raw: string | null;
  minimum_withdraw_thb: string | null;
  minimum_withdraw_thb_kind: string | null;
  minimum_withdraw_thb_raw: string | null;
  minimum_withdraw_usd: string | null;
  minimum_withdraw_usd_kind: string | null;
  minimum_withdraw_usd_raw: string | null;
  fee_withdraw_thb: string | null;
  fee_withdraw_thb_kind: string | null;
  fee_withdraw_thb_raw: string | null;
  fee_withdraw_usd: string | null;
  fee_withdraw_usd_kind: string | null;
  fee_withdraw_usd_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  global_max_cap_percent: string | null;
  global_max_cap_percent_kind: string | null;
  global_max_cap_percent_raw: string | null;
  global_max_cap_amount: string | null;
  global_max_cap_amount_kind: string | null;
  global_max_cap_amount_raw: string | null;
  global_max_cap_currency: string | null;
  global_withdraw_fee: string | null;
  global_withdraw_fee_kind: string | null;
  global_withdraw_fee_raw: string | null;
  global_minimum_withdraw: string | null;
  global_minimum_withdraw_kind: string | null;
  global_minimum_withdraw_raw: string | null;
  global_withdraw_currency: string | null;
  withdraw_processing_days_min: number | null;
  withdraw_processing_days_max: number | null;
  referral_bonus_percent: string | null;
  referral_bonus_percent_stored: boolean | null;
  referral_bonus_percent_kind: string | null;
  referral_bonus_percent_raw: string | null;
  created_at_utc?: string | null;
  updated_at_utc?: string | null;
  extra: Record<string, unknown> | null;
}

function assignFeeNum(
  out: Record<string, unknown>,
  key: string,
  val: string | null,
  kind: string | null,
  raw: string | null,
): void {
  if (kind === 'null') {
    out[key] = null;
    return;
  }
  if (val !== null) {
    out[key] = Number(val);
    return;
  }
  if (kind === 'text' && raw !== null) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) out[key] = parsed;
  } else if (raw !== null) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) out[key] = parsed;
  }
}

export function mapPgFeeRateRow(row: FeeRateSqlRow): FeeRate {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    withdraw_regions: Array.isArray(row.withdraw_regions)
      ? row.withdraw_regions
      : [],
    global_max_cap_mode: row.global_max_cap_mode ?? 'percent',
  };
  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      if (k !== '__raw') out[k] = v;
    }
  }
  assignFeeNum(out, 'system', row.system, row.system_kind, row.system_raw);
  assignFeeNum(out, 'store', row.store, row.store_kind, row.store_raw);
  assignFeeNum(
    out,
    'minimum_withdraw',
    row.minimum_withdraw,
    row.minimum_withdraw_kind,
    row.minimum_withdraw_raw,
  );
  assignFeeNum(
    out,
    'minimum_withdraw_thb',
    row.minimum_withdraw_thb,
    row.minimum_withdraw_thb_kind,
    row.minimum_withdraw_thb_raw,
  );
  assignFeeNum(
    out,
    'minimum_withdraw_usd',
    row.minimum_withdraw_usd,
    row.minimum_withdraw_usd_kind,
    row.minimum_withdraw_usd_raw,
  );
  assignFeeNum(
    out,
    'fee_withdraw_thb',
    row.fee_withdraw_thb,
    row.fee_withdraw_thb_kind,
    row.fee_withdraw_thb_raw,
  );
  assignFeeNum(
    out,
    'fee_withdraw_usd',
    row.fee_withdraw_usd,
    row.fee_withdraw_usd_kind,
    row.fee_withdraw_usd_raw,
  );
  assignFeeNum(out, 'max_cap', row.max_cap, row.max_cap_kind, row.max_cap_raw);
  assignFeeNum(
    out,
    'global_max_cap_percent',
    row.global_max_cap_percent,
    row.global_max_cap_percent_kind,
    row.global_max_cap_percent_raw,
  );
  assignFeeNum(
    out,
    'global_max_cap_amount',
    row.global_max_cap_amount,
    row.global_max_cap_amount_kind,
    row.global_max_cap_amount_raw,
  );
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  assignFeeNum(
    out,
    'global_withdraw_fee',
    row.global_withdraw_fee,
    row.global_withdraw_fee_kind,
    row.global_withdraw_fee_raw,
  );
  assignFeeNum(
    out,
    'global_minimum_withdraw',
    row.global_minimum_withdraw,
    row.global_minimum_withdraw_kind,
    row.global_minimum_withdraw_raw,
  );
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  if (row.withdraw_processing_days_min !== null) {
    out.withdraw_processing_days_min = row.withdraw_processing_days_min;
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = row.withdraw_processing_days_max;
  }
  assignFeeNum(
    out,
    'referral_bonus_percent',
    row.referral_bonus_percent,
    row.referral_bonus_percent_kind,
    row.referral_bonus_percent_raw,
  );
  if (row.created_at_utc !== null && row.created_at_utc !== undefined) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null && row.updated_at_utc !== undefined) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out as unknown as FeeRate;
}

export interface UserSqlRow extends Record<string, unknown> {
  id: string;
  id_firebase: string;
  address: string | null;
  email: string | null;
  username: string | null;
  username_kind: string | null;
  username_raw: unknown;
  country?: string | null;
  market: string | null;
  mobile: string | null;
  wallet_frozen: boolean | null;
  disabled: boolean | null;
  disabled_kind: string | null;
  disabled_text: string | null;
  credit_score: string | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  merged_account_ids: string[] | null;
  deletion_requested_at_utc: string | null;
  deletion_scheduled_for_utc: string | null;
  anonymized_at_utc: string | null;
  anonymized_at_raw: unknown;
  sessions_revoked_at_utc?: string | null;
  created_at_utc?: string | null;
  updated_at_utc?: string | null;
  withdraw_lock_seq: string | number | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgUserRow(
  row: UserSqlRow,
  linkedIds: string[] = [],
): Record<string, unknown> {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    id_firebase: row.id_firebase,
    mycashback_linked_ids: linkedIds.map((id) => new Types.ObjectId(id)),
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__pg_raw' || k === '__id_kind') continue;
    out[k] = v;
  }

  const assignField = (key: string, colVal: unknown, rawOverride?: unknown) => {
    if (raw && key in raw) {
      out[key] = raw[key];
    } else if (rawOverride !== undefined && rawOverride !== null) {
      out[key] = rawOverride;
    } else if (colVal !== null && colVal !== undefined) {
      out[key] = colVal;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  assignField('address', row.address);
  assignField('email', row.email);
  assignField(
    'username',
    row.username,
    row.username_kind !== null ? row.username_raw : undefined,
  );
  assignField('country', row.country);
  assignField('market', row.market);
  assignField('mobile', row.mobile);
  assignField('wallet_frozen', row.wallet_frozen);
  assignField('disabled', row.disabled);
  if (row.disabled_kind === 'text' && row.disabled_text !== null) {
    out.disabled = row.disabled_text;
  }
  if (row.credit_score !== null) {
    out.credit_score = Number(row.credit_score);
  } else if (nullKeys.has('credit_score')) {
    out.credit_score = null;
  }
  if (row.merged_into_user_id !== null) {
    out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
  } else if (
    row.merged_into_user_id_raw !== null &&
    row.merged_into_user_id_raw !== undefined
  ) {
    out.merged_into_user_id = row.merged_into_user_id_raw;
  } else if (nullKeys.has('merged_into_user_id')) {
    out.merged_into_user_id = null;
  }
  if (row.merged_account_ids !== null) {
    out.merged_account_ids = row.merged_account_ids.map(
      (id) => new Types.ObjectId(id),
    );
  }
  assignField(
    'deletion_requested_at',
    asPgUtcDate(row.deletion_requested_at_utc),
  );
  assignField(
    'deletion_scheduled_for',
    asPgUtcDate(row.deletion_scheduled_for_utc),
  );
  assignField(
    'anonymized_at',
    asPgUtcDate(row.anonymized_at_utc),
    row.anonymized_at_raw,
  );
  assignField('sessions_revoked_at', asPgUtcDate(row.sessions_revoked_at_utc));
  if (row.withdraw_lock_seq !== null) {
    out.withdraw_lock_seq = Number(row.withdraw_lock_seq);
  }
  if (row.created_at_utc !== null && row.created_at_utc !== undefined) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null && row.updated_at_utc !== undefined) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

export interface WithdrawSqlRow extends Record<string, unknown> {
  id: string;
  id_kind: string | null;
  id_raw: unknown;
  address: string | null;
  account_number: string | null;
  account_name: string | null;
  bank_name: string | null;
  amount_total: string;
  amount_total_raw: unknown;
  amount_net: string;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  percent_fee: string;
  percent_fee_raw: unknown;
  status: string;
  status_kind: string | null;
  status_raw: unknown;
  method: string;
  tx_hash: string | null;
  tx_hash_record: string | null;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  conversion_id: Array<string | number>;
  currency: string;
  currency_kind: string | null;
  currency_raw: unknown;
  slip_file: string | null;
  market: string | null;
  market_is_null: boolean | null;
  mycashback_id: string[] | null;
  mycashback_voided_at_utc: string | null;
  mycashback_void_reason: string | null;
  parent_withdraw_id: string | null;
  parent_withdraw_id_kind: string | null;
  parent_withdraw_id_raw: unknown;
  mycashback_companion_amount: string | null;
  rate: string | null;
  idempotency_key: string | null;
  idempotency_effect_hash: string | null;
  chain_record_state: string | null;
  chain_record_chain_id: string | number | null;
  chain_record_lease_until_utc: string | null;
  chain_record_lease_owner: string | null;
  chain_record_confirmed_at_utc: string | null;
  chain_record_broadcast_hash: string | null;
  chain_record_broadcast_at_utc: string | null;
  chain_record_attempts: number | null;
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
  rejection_reason: string | null;
  payout_correction_fields: string[] | null;
  payout_correction_note: string | null;
  payout_correction_requested_at_utc: string | null;
  payout_correction_requested_by: string | null;
  payout_correction_expires_at_utc: string | null;
  payout_correction_noticed_at_utc: string | null;
  payout_correction_reminded_at_utc: string | null;
  rejection_code: string | null;
  payout_correction_corrected_at_utc: string | null;
  payout_correction_previous_account_number: string | null;
  payout_correction_previous_account_name: string | null;
  payout_correction_previous_bank_name: string | null;
  withdraw_mode: string | null;
  chain: string | null;
  authorization_expires_at_utc: string | null;
  authorization_state: string | null;
  authorization_request_hash: string | null;
  authorization_signature: string | null;
  authorization_amount_atomic: string | null;
  authorization_conversion_hash: string | null;
  authorization_chain_id: string | number | null;
  authorization_contract: string | null;
  authorization_slot_active: boolean | null;
  paid_by: string | null;
  paid_at_utc: string | null;
  approved_by: string | null;
  approved_at_utc: string | null;
  withdraw_fee_base: string | null;
  withdraw_fee_discount: string | null;
  withdraw_fee_final: string | null;
  gogopass_fee_waiver: string | null;
  gogopass_benefit_period_start_utc: string | null;
  gogopass_benefit_period_end_utc: string | null;
  gogopass_benefit_slot: number | null;
  coupon_id: string | null;
  coupon_code: string | null;
  account_closure_payout: boolean | null;
  returned_at_utc: string | null;
  returned_by: string | null;
  return_reason: string | null;
  return_evidence_file: string | null;
  return_fixed_at_utc: string | null;
  sla_paused_at_utc: string | null;
  sla_paused_bank_days: number | null;
  payout_address_differs_from_signin_wallet: boolean | null;
  payout_wallet_step_up_method: string | null;
  payout_wallet_cooldown_ends_at_utc: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgWithdrawRow(row: WithdrawSqlRow): WithdrawDocument {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id:
      row.id_kind === 'text'
        ? row.id
        : row.id_kind !== null && row.id_raw !== null
          ? row.id_raw
          : new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__raw') out[k] = v;
  }

  const put = (key: string, val: unknown, explicitNull = false) => {
    if (absent.has(key)) return;
    if (raw && key in raw) {
      out[key] = raw[key];
      return;
    }
    if (val !== null && val !== undefined) {
      out[key] = val;
    } else if (explicitNull || nulls.has(key)) {
      out[key] = null;
    }
  };

  put('address', row.address);
  put('account_number', row.account_number);
  put('account_name', row.account_name);
  put('bank_name', row.bank_name);
  put(
    'amount_total',
    row.amount_total_raw !== null
      ? row.amount_total_raw
      : Number(row.amount_total),
  );
  put(
    'amount_net',
    row.amount_net_kind === 'text' && row.amount_net_raw !== null
      ? row.amount_net_raw
      : row.amount_net_raw !== null
        ? row.amount_net_raw
        : Number(row.amount_net),
  );
  put(
    'percent_fee',
    row.percent_fee_raw !== null
      ? row.percent_fee_raw
      : Number(row.percent_fee),
  );
  put(
    'status',
    row.status_kind !== null && row.status_raw !== null
      ? row.status_raw
      : row.status,
  );
  put('method', row.method);
  put('tx_hash', row.tx_hash);
  put('tx_hash_record', row.tx_hash_record);
  if (!absent.has('user_id')) {
    if (row.user_id_kind === 'text') {
      out.user_id = row.user_id_raw ?? row.user_id;
    } else if (row.user_id_kind !== null && row.user_id_raw !== null) {
      out.user_id = row.user_id_raw;
    } else {
      out.user_id = new Types.ObjectId(row.user_id);
    }
  }
  put(
    'conversion_id',
    Array.isArray(row.conversion_id) ? row.conversion_id.map(Number) : [],
  );
  put(
    'currency',
    row.currency_kind !== null && row.currency_raw !== null
      ? row.currency_raw
      : row.currency,
  );
  put('slip_file', row.slip_file);
  put('market', row.market, row.market_is_null === true);
  put(
    'mycashback_id',
    row.mycashback_id !== null
      ? row.mycashback_id.map((id) => new Types.ObjectId(id))
      : null,
  );
  put('mycashback_voided_at', asPgUtcDate(row.mycashback_voided_at_utc));
  put('mycashback_void_reason', row.mycashback_void_reason);
  if (!absent.has('parent_withdraw_id')) {
    if (row.parent_withdraw_id_kind === 'text') {
      out.parent_withdraw_id =
        row.parent_withdraw_id_raw ?? row.parent_withdraw_id;
    } else if (row.parent_withdraw_id !== null) {
      out.parent_withdraw_id = new Types.ObjectId(row.parent_withdraw_id);
    } else if (nulls.has('parent_withdraw_id')) {
      out.parent_withdraw_id = null;
    }
  }
  put(
    'mycashback_companion_amount',
    pgNumericOrNull(row.mycashback_companion_amount),
  );
  put('rate', pgNumericOrNull(row.rate));
  put('idempotency_key', row.idempotency_key);
  put('idempotency_effect_hash', row.idempotency_effect_hash);
  put('chain_record_state', row.chain_record_state);
  put(
    'chain_record_chain_id',
    row.chain_record_chain_id !== null
      ? Number(row.chain_record_chain_id)
      : null,
  );
  put(
    'chain_record_lease_until',
    asPgUtcDate(row.chain_record_lease_until_utc),
  );
  put('chain_record_lease_owner', row.chain_record_lease_owner);
  put(
    'chain_record_confirmed_at',
    asPgUtcDate(row.chain_record_confirmed_at_utc),
  );
  put('chain_record_broadcast_hash', row.chain_record_broadcast_hash);
  put(
    'chain_record_broadcast_at',
    asPgUtcDate(row.chain_record_broadcast_at_utc),
  );
  put('chain_record_attempts', row.chain_record_attempts);
  put(
    'flagged',
    row.flagged_kind !== null && row.flagged_raw !== null
      ? row.flagged_raw
      : row.flagged,
  );
  put(
    'flag_reason',
    row.flag_reason_kind !== null && row.flag_reason_raw !== null
      ? row.flag_reason_raw
      : row.flag_reason,
  );
  put('admin_flag_reason', row.admin_flag_reason);
  put(
    'flag_source',
    row.flag_source_kind !== null && row.flag_source_raw !== null
      ? row.flag_source_raw
      : row.flag_source,
  );
  put('admin_flag_reason_flagged', row.admin_flag_reason_flagged);
  put('rejection_reason', row.rejection_reason);
  put('payout_correction_fields', row.payout_correction_fields);
  put('payout_correction_note', row.payout_correction_note);
  put(
    'payout_correction_requested_at',
    asPgUtcDate(row.payout_correction_requested_at_utc),
  );
  put('payout_correction_requested_by', row.payout_correction_requested_by);
  put(
    'payout_correction_expires_at',
    asPgUtcDate(row.payout_correction_expires_at_utc),
  );
  put(
    'payout_correction_noticed_at',
    asPgUtcDate(row.payout_correction_noticed_at_utc),
  );
  put(
    'payout_correction_reminded_at',
    asPgUtcDate(row.payout_correction_reminded_at_utc),
  );
  put('rejection_code', row.rejection_code);
  put(
    'payout_correction_corrected_at',
    asPgUtcDate(row.payout_correction_corrected_at_utc),
  );
  put(
    'payout_correction_previous_account_number',
    row.payout_correction_previous_account_number,
  );
  put(
    'payout_correction_previous_account_name',
    row.payout_correction_previous_account_name,
  );
  put(
    'payout_correction_previous_bank_name',
    row.payout_correction_previous_bank_name,
  );
  put('withdraw_mode', row.withdraw_mode);
  put('chain', row.chain);
  put(
    'authorization_expires_at',
    asPgUtcDate(row.authorization_expires_at_utc),
  );
  put('authorization_state', row.authorization_state);
  put('authorization_request_hash', row.authorization_request_hash);
  put('authorization_signature', row.authorization_signature);
  put('authorization_amount_atomic', row.authorization_amount_atomic);
  put('authorization_conversion_hash', row.authorization_conversion_hash);
  put(
    'authorization_chain_id',
    row.authorization_chain_id !== null
      ? Number(row.authorization_chain_id)
      : null,
  );
  put('authorization_contract', row.authorization_contract);
  put('authorization_slot_active', row.authorization_slot_active);
  put('paid_by', row.paid_by);
  put('paid_at', asPgUtcDate(row.paid_at_utc));
  put('approved_by', row.approved_by);
  put('approved_at', asPgUtcDate(row.approved_at_utc));
  put('withdraw_fee_base', pgNumericOrNull(row.withdraw_fee_base));
  put('withdraw_fee_discount', pgNumericOrNull(row.withdraw_fee_discount));
  put('withdraw_fee_final', pgNumericOrNull(row.withdraw_fee_final));
  put('gogopass_fee_waiver', pgNumericOrNull(row.gogopass_fee_waiver));
  put(
    'gogopass_benefit_period_start',
    asPgUtcDate(row.gogopass_benefit_period_start_utc),
  );
  put(
    'gogopass_benefit_period_end',
    asPgUtcDate(row.gogopass_benefit_period_end_utc),
  );
  put('gogopass_benefit_slot', row.gogopass_benefit_slot);
  if (!absent.has('coupon_id')) {
    if (row.coupon_id !== null) {
      out.coupon_id = new Types.ObjectId(row.coupon_id);
    } else if (nulls.has('coupon_id')) {
      out.coupon_id = null;
    }
  }
  put('coupon_code', row.coupon_code);
  put('account_closure_payout', row.account_closure_payout);
  put('returned_at', asPgUtcDate(row.returned_at_utc));
  put('returned_by', row.returned_by);
  put('return_reason', row.return_reason);
  put('return_evidence_file', row.return_evidence_file);
  put('return_fixed_at', asPgUtcDate(row.return_fixed_at_utc));
  put('sla_paused_at', asPgUtcDate(row.sla_paused_at_utc));
  put('sla_paused_bank_days', row.sla_paused_bank_days);
  put(
    'payout_address_differs_from_signin_wallet',
    row.payout_address_differs_from_signin_wallet,
  );
  put('payout_wallet_step_up_method', row.payout_wallet_step_up_method);
  put(
    'payout_wallet_cooldown_ends_at',
    asPgUtcDate(row.payout_wallet_cooldown_ends_at_utc),
  );
  put('createdAt', asPgUtcDate(row.created_at_utc));
  put(
    'updatedAt',
    row.updated_at_kind !== null && row.updated_at_raw !== null
      ? row.updated_at_raw
      : asPgUtcDate(row.updated_at_utc),
  );

  return out as unknown as WithdrawDocument;
}

export interface WithdrawMethodSqlRow extends Record<string, unknown> {
  id: string;
  account_no: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
  is_default: boolean | null;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  needs_update_at_utc: string | null;
  needs_update_reason: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgWithdrawMethodRow(
  row: WithdrawMethodSqlRow,
): Record<string, unknown> {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = new Set(row.stored_absent_keys ?? []);
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__raw') out[k] = v;
  }
  if (!absentKeys.has('account_no')) {
    out.account_no =
      raw && 'account_no' in raw ? raw.account_no : row.account_no;
  }
  if (!absentKeys.has('account_name')) out.account_name = row.account_name;
  if (!absentKeys.has('bank_name')) out.bank_name = row.bank_name;
  if (!absentKeys.has('bank_code')) out.bank_code = row.bank_code;
  if (!absentKeys.has('user_id')) {
    if (row.user_id_kind === 'text') out.user_id = row.user_id;
    else if (row.user_id_kind !== null && row.user_id_raw !== null) {
      out.user_id = row.user_id_raw;
    } else out.user_id = new Types.ObjectId(row.user_id);
  }
  if (!absentKeys.has('is_default')) {
    if (row.is_default !== null) out.is_default = row.is_default;
    else if (nullKeys.has('is_default')) out.is_default = null;
  }
  if (!absentKeys.has('needs_update_at')) {
    if (row.needs_update_at_utc !== null) {
      out.needs_update_at = new Date(row.needs_update_at_utc);
    } else if (nullKeys.has('needs_update_at')) {
      out.needs_update_at = null;
    }
  }
  if (!absentKeys.has('needs_update_reason')) {
    if (row.needs_update_reason !== null) {
      out.needs_update_reason = row.needs_update_reason;
    } else if (nullKeys.has('needs_update_reason')) {
      out.needs_update_reason = null;
    }
  }
  if (!absentKeys.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absentKeys.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

export interface WithdrawFeeCouponSqlRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  description: string | null;
  discount_mode: string;
  discount_value: string;
  currency: string;
  start_at_utc: string | null;
  end_at_utc: string | null;
  disabled: boolean | null;
  quantity: number | null;
  quantity_used: number;
  unlimited_quantity: boolean | null;
  usage_per_user: number;
  applies_to: string[] | null;
  min_withdraw_amount: string | null;
  extra: Record<string, unknown> | null;
}

export function mapPgFeeCouponRow(
  row: WithdrawFeeCouponSqlRow,
): WithdrawFeeCouponDocument {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    code: row.code,
    name: row.name,
    discount_mode: row.discount_mode,
    discount_value: Number(row.discount_value),
    currency: row.currency,
    start_at: asPgUtcDate(row.start_at_utc),
    end_at: asPgUtcDate(row.end_at_utc),
    quantity_used: row.quantity_used,
    usage_per_user: row.usage_per_user,
    applies_to: row.applies_to ?? [],
  };
  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      if (k !== '__raw') out[k] = v;
    }
  }
  if (row.description !== null) out.description = row.description;
  if (row.disabled !== null) out.disabled = row.disabled;
  if (row.quantity !== null) out.quantity = row.quantity;
  if (row.unlimited_quantity !== null)
    out.unlimited_quantity = row.unlimited_quantity;
  if (row.min_withdraw_amount !== null) {
    out.min_withdraw_amount = Number(row.min_withdraw_amount);
  }
  return out as unknown as WithdrawFeeCouponDocument;
}

export interface WalletAdjustmentSqlRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  type: string;
  amount: string;
  currency: string | null;
  reward_kind: string | null;
  reason: string;
  reference: string | null;
  not_for_order: boolean | null;
  compensation_order_partner: string | null;
  compensation_order_shop_offer_id: string | number | null;
  compensation_order_shop_merchant_id: string | number | null;
  compensation_order_shop_name: string | null;
  compensation_order_order_number: string | null;
  compensation_order_order_number_key: string | null;
  compensation_order_raw: unknown;
  admin_id: string;
  admin_name: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgWalletAdjustmentRow(
  row: WalletAdjustmentSqlRow,
): Record<string, unknown> {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    user_id: new Types.ObjectId(row.user_id),
    type: row.type,
    amount: Number(row.amount),
    reason: row.reason,
    admin_id: row.admin_id,
    admin_name: row.admin_name,
    idempotency_key: row.idempotency_key,
    idempotency_effect_hash: row.idempotency_effect_hash,
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__raw' && k !== '__user_id_kind') out[k] = v;
  }
  if (!absent.has('currency')) {
    if (row.currency !== null) out.currency = row.currency;
    else if (nulls.has('currency')) out.currency = null;
  }
  if (!absent.has('reward_kind') && row.reward_kind !== null) {
    out.reward_kind = row.reward_kind;
  }
  if (!absent.has('reference')) {
    if (row.reference !== null) out.reference = row.reference;
    else if (nulls.has('reference')) out.reference = null;
  }
  if (!absent.has('not_for_order') && row.not_for_order !== null) {
    out.not_for_order = row.not_for_order;
  }
  if (
    row.compensation_order_raw !== null &&
    row.compensation_order_raw !== undefined
  ) {
    out.compensation_order = row.compensation_order_raw;
  } else if (row.compensation_order_partner !== null) {
    out.compensation_order = {
      partner: row.compensation_order_partner,
      shop_offer_id: Number(row.compensation_order_shop_offer_id),
      shop_merchant_id: Number(row.compensation_order_shop_merchant_id),
      shop_name: row.compensation_order_shop_name,
      order_number: row.compensation_order_order_number,
      order_number_key: row.compensation_order_order_number_key,
    };
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absent.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

export interface QuestSqlRow extends Record<string, unknown> {
  id: string;
  name: string | null;
  title: string | null;
  reward_model: string | null;
  quest_type: string | null;
  status: string | null;
  start_date_utc: string | null;
  end_date_utc: string | null;
  reward_status: boolean | null;
  reward_distribution_mode: string | null;
  reward_distribution_delay_days: number | null;
  reward_distribution_scheduled_at_utc: string | null;
  legacy_payout_reconciliation_status: string | null;
  legacy_payout_reconciliation_version: number | null;
  legacy_payout_config_checksum: string | null;
  legacy_rank_payout_completed_at_utc: string | null;
  rewards: unknown;
  tasks: unknown;
  extra: Record<string, unknown> | null;
}

export function mapPgQuestRow(row: QuestSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      if (k !== '__raw') out[k] = v;
    }
  }
  if (row.name !== null) out.name = row.name;
  if (row.title !== null) out.title = row.title;
  if (row.reward_model !== null) out.reward_model = row.reward_model;
  if (row.quest_type !== null) out.quest_type = row.quest_type;
  if (row.status !== null) out.status = row.status;
  if (row.start_date_utc !== null)
    out.start_date = new Date(row.start_date_utc);
  if (row.end_date_utc !== null) out.end_date = new Date(row.end_date_utc);
  if (row.reward_status !== null) out.reward_status = row.reward_status;
  if (row.reward_distribution_mode !== null) {
    out.reward_distribution_mode = row.reward_distribution_mode;
  }
  if (row.reward_distribution_delay_days !== null) {
    out.reward_distribution_delay_days = row.reward_distribution_delay_days;
  }
  if (row.reward_distribution_scheduled_at_utc !== null) {
    out.reward_distribution_scheduled_at = new Date(
      row.reward_distribution_scheduled_at_utc,
    );
  }
  if (row.legacy_payout_reconciliation_status !== null) {
    out.legacy_payout_reconciliation_status =
      row.legacy_payout_reconciliation_status;
  }
  if (row.legacy_payout_reconciliation_version !== null) {
    out.legacy_payout_reconciliation_version =
      row.legacy_payout_reconciliation_version;
  }
  if (row.legacy_payout_config_checksum !== null) {
    out.legacy_payout_config_checksum = row.legacy_payout_config_checksum;
  }
  if (row.legacy_rank_payout_completed_at_utc !== null) {
    out.legacy_rank_payout_completed_at = new Date(
      row.legacy_rank_payout_completed_at_utc,
    );
  }
  if (row.rewards !== null) out.rewards = row.rewards;
  if (row.tasks !== null) out.tasks = row.tasks;
  return out;
}

export interface LegacyManifestSqlRow extends Record<string, unknown> {
  id: string;
  manifest_key: string;
  quest_id: string;
  reward_type: string;
  reconciliation_version: number;
  status: string;
  recipients: unknown;
  manifest_hash: string;
  quest_config_checksum: string;
  completed_at_utc: string | null;
}

export function mapPgLegacyManifestRow(
  row: LegacyManifestSqlRow,
): LegacyRewardManifest {
  return {
    manifest_key: row.manifest_key,
    quest_id: row.quest_id,
    reward_type: row.reward_type as LegacyRewardManifest['reward_type'],
    reconciliation_version: row.reconciliation_version,
    status: row.status as LegacyRewardManifest['status'],
    recipients: Array.isArray(row.recipients)
      ? (row.recipients as LegacyRewardManifest['recipients'])
      : [],
    manifest_hash: row.manifest_hash,
    quest_config_checksum: row.quest_config_checksum,
    ...(row.completed_at_utc
      ? { completed_at: new Date(row.completed_at_utc) }
      : {}),
  };
}

export interface MembershipSqlRow extends Record<string, unknown> {
  id: string;
  user_id: string | null;
  tier_id: string | null;
  status: string | null;
  start_date_utc: string | null;
  end_date_utc: string | null;
  end_date_text: string | null;
  source: string | null;
  provider_entitlement_id: string | null;
  provider_product_id: string | null;
  provider_environment: string | null;
  provider_status: string | null;
  will_renew: boolean | null;
  original_purchase_at_utc: string | null;
  last_verified_at_utc: string | null;
  benefits_terminated_at_utc: string | null;
  cancelled_at_utc: string | null;
  cancelled_at_text: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgMembershipRow(
  row: MembershipSqlRow,
): Record<string, unknown> {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      if (k !== '__raw') out[k] = v;
    }
  }
  if (row.user_id !== null) out.user_id = new Types.ObjectId(row.user_id);
  else if (nullKeys.has('user_id')) out.user_id = null;
  if (row.tier_id !== null) out.tier_id = row.tier_id;
  else if (nullKeys.has('tier_id')) out.tier_id = null;
  if (row.status !== null) out.status = row.status;
  if (row.start_date_utc) out.start_date = new Date(row.start_date_utc);
  if (row.end_date_utc) out.end_date = new Date(row.end_date_utc);
  if (row.source !== null) out.source = row.source;
  if (row.provider_entitlement_id !== null) {
    out.provider_entitlement_id = row.provider_entitlement_id;
  }
  if (row.provider_product_id !== null) {
    out.provider_product_id = row.provider_product_id;
  }
  if (row.provider_environment !== null) {
    out.provider_environment = row.provider_environment;
  }
  if (row.provider_status !== null) out.provider_status = row.provider_status;
  if (row.will_renew !== null) out.will_renew = row.will_renew;
  if (row.original_purchase_at_utc) {
    out.original_purchase_at = new Date(row.original_purchase_at_utc);
  }
  if (row.last_verified_at_utc) {
    out.last_verified_at = new Date(row.last_verified_at_utc);
  }
  if (row.benefits_terminated_at_utc) {
    out.benefits_terminated_at = new Date(row.benefits_terminated_at_utc);
  }
  if (row.cancelled_at_utc) out.cancelled_at = new Date(row.cancelled_at_utc);
  if (row.created_at_utc) out.createdAt = new Date(row.created_at_utc);
  if (row.updated_at_utc) out.updatedAt = new Date(row.updated_at_utc);
  return out;
}

export interface ConversionSqlRow extends Record<string, unknown> {
  id: string;
  id_kind: string | null;
  conversion_id: string;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string;
  offer_id_raw: unknown;
  catalog_offer_id: string | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  offer_name: string;
  merchant_id: string;
  source: string | null;
  source_kind: string | null;
  aff_sub1: string | null;
  aff_sub2: string | null;
  aff_sub3: string | null;
  aff_sub4: string | null;
  aff_sub5: string | null;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  merged_from_user_id: string | null;
  attribution_source: string | null;
  conversion_status: string;
  conversion_status_raw: unknown;
  partner_status: string | null;
  partner_paid_at_utc: string | null;
  partner_approved_at_utc: string | null;
  partner_reversal_open_at_utc: string | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  upsize_window_matched: boolean | null;
  upsize_window_matched_is_null: boolean | null;
  upsize_max_cap_snapshot: string | null;
  upsize_snapshot_at_utc: string | null;
  terms_fee_percent: string | null;
  terms_fee_percent_is_null: boolean | null;
  terms_max_cap: string | null;
  locked_cashback: string | null;
  affiliate_remarks: string | null;
  rejection_reason_type: string | null;
  currency: string;
  original_currency: string | null;
  sale_amount: string;
  payout: string;
  payout_kind: string | null;
  payout_raw: unknown;
  base_payout: string | null;
  bonus_payout: string | null;
  raw: Record<string, unknown> | null;
  add_point: boolean | null;
  flagged: boolean | null;
  flagged_kind: string | null;
  flagged_raw: unknown;
  flag_reason: string | null;
  flag_source: string | null;
  hold_release: unknown;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  reward_idempotency_effect_hash: string | null;
  reward_idempotency_actor_id: string | null;
  quest_payout_key: string | null;
  lifecycle_transition_version?: string | number | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export interface OfferSqlRow extends Record<string, unknown> {
  id: string;
  offer_id: string | null;
  offer_id_raw: unknown;
  offer_name: string | null;
  offer_name_display: string | null;
  source: string | null;
  max_cap: string | null;
  upsize_max_cap: string | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  logo_circle: string | null;
  logo: string | null;
  banner: string | null;
  banner_mobile: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
}

export function mapPgConversionBase(
  row: ConversionSqlRow,
): Record<string, unknown> {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: row.id_kind === 'text' ? row.id : new Types.ObjectId(row.id),
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__raw') out[k] = v;
  }

  const put = (key: string, val: unknown) => {
    if (absent.has(key)) return;
    if (raw && key in raw) {
      out[key] = raw[key];
      return;
    }
    if (val !== null && val !== undefined) out[key] = val;
    else if (nulls.has(key)) out[key] = null;
  };

  if (!absent.has('user_id')) {
    if (row.user_id_kind === 'text' && row.user_id_raw !== null) {
      out.user_id = row.user_id_raw;
    } else if (row.user_id !== null) {
      out.user_id = new Types.ObjectId(row.user_id);
    } else if (nulls.has('user_id')) {
      out.user_id = null;
    }
  }
  put(
    'merged_from_user_id',
    row.merged_from_user_id
      ? new Types.ObjectId(row.merged_from_user_id)
      : null,
  );
  put(
    'conversion_id',
    row.conversion_id_kind === 'text' && row.conversion_id_raw !== null
      ? row.conversion_id_raw
      : Number(row.conversion_id),
  );
  put('provider_conversion_id', row.provider_conversion_id);
  put('provider_account', row.provider_account);
  put(
    'offer_id',
    row.offer_id_raw !== null ? row.offer_id_raw : Number(row.offer_id),
  );
  put('catalog_offer_id', pgNumericOrNull(row.catalog_offer_id));
  put('catalog_offer_source', row.catalog_offer_source);
  put('catalog_max_cap', pgNumericOrNull(row.catalog_max_cap));
  put('catalog_currency', row.catalog_currency);
  put('catalog_policy_version', row.catalog_policy_version);
  put('offer_name', row.offer_name);
  put('merchant_id', Number(row.merchant_id));
  if (!absent.has('source')) {
    if (row.source_kind === 'null' || nulls.has('source')) out.source = null;
    else if (row.source !== null) out.source = row.source;
  }
  put('aff_sub1', row.aff_sub1);
  put('aff_sub2', row.aff_sub2);
  put('aff_sub3', row.aff_sub3);
  put('aff_sub4', row.aff_sub4);
  put('aff_sub5', row.aff_sub5);
  put('adv_sub1', row.adv_sub1);
  put('adv_sub2', row.adv_sub2);
  put('adv_sub3', row.adv_sub3);
  put('adv_sub4', row.adv_sub4);
  put('adv_sub5', row.adv_sub5);
  put('attribution_source', row.attribution_source);
  put(
    'conversion_status',
    row.conversion_status_raw !== null
      ? row.conversion_status_raw
      : row.conversion_status,
  );
  put('partner_status', row.partner_status);
  put('partner_paid_at', asPgUtcDate(row.partner_paid_at_utc));
  put('partner_approved_at', asPgUtcDate(row.partner_approved_at_utc));
  put(
    'partner_reversal_open_at',
    asPgUtcDate(row.partner_reversal_open_at_utc),
  );
  if (!absent.has('datetime_conversion')) {
    if (
      row.datetime_conversion_kind === 'raw' &&
      row.datetime_conversion_raw !== null
    ) {
      out.datetime_conversion = row.datetime_conversion_raw;
    } else if (row.datetime_conversion_utc !== null) {
      out.datetime_conversion = new Date(row.datetime_conversion_utc);
    }
  }
  if (!absent.has('upsize_window_matched')) {
    if (row.upsize_window_matched_is_null) out.upsize_window_matched = null;
    else if (row.upsize_window_matched !== null) {
      out.upsize_window_matched = row.upsize_window_matched;
    }
  }
  put('upsize_max_cap_snapshot', pgNumericOrNull(row.upsize_max_cap_snapshot));
  put('upsize_snapshot_at', asPgUtcDate(row.upsize_snapshot_at_utc));
  if (!absent.has('terms_fee_percent')) {
    if (row.terms_fee_percent_is_null) out.terms_fee_percent = null;
    else if (row.terms_fee_percent !== null) {
      out.terms_fee_percent = Number(row.terms_fee_percent);
    }
  }
  put('terms_max_cap', pgNumericOrNull(row.terms_max_cap));
  put('locked_cashback', pgNumericOrNull(row.locked_cashback));
  put('affiliate_remarks', row.affiliate_remarks);
  put('rejection_reason_type', row.rejection_reason_type);
  put('currency', row.currency);
  put('original_currency', row.original_currency);
  put('sale_amount', Number(row.sale_amount));
  put(
    'payout',
    row.payout_kind !== null && row.payout_raw !== null
      ? row.payout_raw
      : Number(row.payout),
  );
  put('base_payout', pgNumericOrNull(row.base_payout));
  put('bonus_payout', pgNumericOrNull(row.bonus_payout));
  put('raw', row.raw);
  put('add_point', row.add_point);
  put(
    'flagged',
    row.flagged_kind !== null && row.flagged_raw !== null
      ? row.flagged_raw
      : row.flagged,
  );
  put('flag_reason', row.flag_reason);
  put('flag_source', row.flag_source);
  put('hold_release', row.hold_release);
  put('quest_synthetic_reward', row.quest_synthetic_reward);
  put('reward_idempotency_key', row.reward_idempotency_key);
  put('reward_idempotency_effect_hash', row.reward_idempotency_effect_hash);
  put('reward_idempotency_actor_id', row.reward_idempotency_actor_id);
  put('quest_payout_key', row.quest_payout_key);
  put(
    'lifecycle_transition_version',
    row.lifecycle_transition_version !== null &&
      row.lifecycle_transition_version !== undefined
      ? Number(row.lifecycle_transition_version)
      : null,
  );
  put('createdAt', asPgUtcDate(row.created_at_utc));
  put('updatedAt', asPgUtcDate(row.updated_at_utc));
  return out;
}

export function mapPgOfferRow(row: OfferSqlRow): Record<string, unknown> {
  const extra = row.extra ?? {};
  const absent = new Set(
    Array.isArray(extra.__absent_keys) ? extra.__absent_keys.map(String) : [],
  );
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__raw' && k !== '__absent_keys') out[k] = v;
  }
  if (!absent.has('offer_id')) {
    if (row.offer_id_raw !== null) out.offer_id = row.offer_id_raw;
    else if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  }
  if (!absent.has('offer_name') && row.offer_name !== null) {
    out.offer_name = row.offer_name;
  }
  if (row.offer_name_display !== null) {
    out.offer_name_display = row.offer_name_display;
  }
  if (!absent.has('source')) {
    if (row.source !== null) out.source = row.source;
    else if (nulls.has('source')) out.source = null;
  }
  if (!absent.has('max_cap')) {
    if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
    else if (nulls.has('max_cap')) out.max_cap = null;
  }
  if (!absent.has('upsize_max_cap')) {
    if (row.upsize_max_cap !== null) {
      out.upsize_max_cap = Number(row.upsize_max_cap);
    } else if (nulls.has('upsize_max_cap')) {
      out.upsize_max_cap = null;
    }
  }
  if (!absent.has('upsize_start_date') && row.upsize_start_date !== null) {
    out.upsize_start_date = row.upsize_start_date;
  }
  if (!absent.has('upsize_end_date') && row.upsize_end_date !== null) {
    out.upsize_end_date = row.upsize_end_date;
  }
  if (!absent.has('upsize_start_time') && row.upsize_start_time !== null) {
    out.upsize_start_time = row.upsize_start_time;
  }
  if (!absent.has('upsize_end_time') && row.upsize_end_time !== null) {
    out.upsize_end_time = row.upsize_end_time;
  }
  out.logo_desktop = row.logo_desktop ?? null;
  out.logo_mobile = row.logo_mobile ?? null;
  out.logo_circle = row.logo_circle ?? null;
  out.logo = row.logo ?? null;
  out.banner = row.banner ?? null;
  out.banner_mobile = row.banner_mobile ?? null;
  return out;
}

export function buildLedgerConversionProjection(
  conv: Record<string, unknown>,
  matchedOffer: Record<string, unknown> | undefined,
  params: {
    feeSystemPercent: number;
    feeMaxCap: unknown;
    maxCapEnforceFrom: Date | null;
    adminRewardRows?: boolean;
    memberStatusWords?: boolean;
    adminPaidOnlyFrom: Date | null;
    paidOnlyFrom: Date | null;
  },
): Record<string, unknown> {
  const feeMaxCapNum =
    typeof params.feeMaxCap === 'number' && Number.isFinite(params.feeMaxCap)
      ? params.feeMaxCap
      : Number.NaN;
  const offCap = offCapOf(feeMaxCapNum);
  const enforceFrom =
    params.maxCapEnforceFrom ??
    resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
  const upsizeEnforceFrom = upsizeMaxCapEnforceFromEnv();

  const isManual = isManualCatalogConversion(conv);
  let maxCapForRow: number | null;
  if (isManual) {
    if (typeof conv.catalog_max_cap === 'number') {
      maxCapForRow = conv.catalog_max_cap > 0 ? conv.catalog_max_cap : offCap;
    } else {
      maxCapForRow = null;
    }
  } else {
    const upsizeCap = upsizeEnforceFrom
      ? resolveConversionUpsizeMaxCap({
          conversion: conv,
          offer: matchedOffer,
          enforceFrom: upsizeEnforceFrom,
        })
      : null;
    if (upsizeCap !== null) {
      maxCapForRow = upsizeCap;
    } else if (matchedOffer && typeof matchedOffer.max_cap === 'number') {
      maxCapForRow = matchedOffer.max_cap > 0 ? matchedOffer.max_cap : offCap;
    } else {
      maxCapForRow = Number.isFinite(feeMaxCapNum) ? feeMaxCapNum : null;
    }
  }

  let policyResolved = true;
  if (isManual) {
    const claimed = String(
      conv.original_currency ?? conv.currency ?? 'THB',
    ).toUpperCase();
    policyResolved =
      typeof conv.catalog_max_cap === 'number' &&
      conv.catalog_max_cap >= 0 &&
      typeof conv.catalog_policy_version === 'number' &&
      conv.catalog_policy_version > 0 &&
      conv.catalog_currency === claimed;
  }

  const rawPayout =
    typeof conv.payout === 'number' ? conv.payout : Number(conv.payout ?? 0);
  let payoutNew: unknown;
  if (isFeeExemptConversion(conv)) {
    payoutNew = conv.payout;
  } else {
    const locked = isCashbackLockEnabled() ? lockedCashbackOf(conv) : null;
    if (locked !== null) {
      payoutNew = locked;
    } else {
      const terms = storedPurchaseTerms(conv, feeMaxCapNum);
      if (terms) {
        payoutNew = purchaseTermsNet(rawPayout, terms);
      } else {
        const cap = effectiveMaxCap({
          datetimeConversion: conv.datetime_conversion as
            Date | string | undefined,
          firstStoredAt: conv.createdAt as Date | string | undefined,
          cutoff: enforceFrom,
          offerMaxCap: maxCapForRow,
          feeMaxCap: feeMaxCapNum,
        });
        payoutNew =
          maxCapForRow === null &&
          (!Number.isFinite(
            conv.datetime_conversion instanceof Date
              ? conv.datetime_conversion.getTime()
              : NaN,
          ) ||
            (conv.datetime_conversion as Date).getTime() >=
              enforceFrom.getTime())
            ? null
            : cappedConversionNet(rawPayout, params.feeSystemPercent, cap);
      }
    }
  }

  const rawPayload =
    conv.raw && typeof conv.raw === 'object'
      ? (conv.raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: conv._id,
    conversion_id: conv.conversion_id,
    adv_sub1: conv.adv_sub1,
    adv_sub2: conv.adv_sub2,
    adv_sub3: conv.adv_sub3,
    adv_sub4: conv.adv_sub4,
    adv_sub5: conv.adv_sub5,
    aff_sub1: conv.aff_sub1,
    aff_sub2: conv.aff_sub2,
    aff_sub3: conv.aff_sub3,
    aff_sub4: conv.aff_sub4,
    aff_sub5: conv.aff_sub5,
    affiliate_remarks: conv.affiliate_remarks,
    rejection_reason_type: conv.rejection_reason_type,
    base_payout: conv.base_payout,
    bonus_payout: conv.bonus_payout,
    conversion_status: conv.conversion_status,
    original_conversion_status: rawPayload?.original_conversion_status,
    currency: conv.currency,
    datetime_conversion: conv.datetime_conversion,
    merchant_id: conv.merchant_id,
    offer_id: conv.offer_id,
    offer_name: conv.offer_name,
    offer_name_display:
      matchedOffer?.offer_name_display ?? matchedOffer?.offer_name ?? null,
    offer_media: {
      logo_desktop: matchedOffer?.logo_desktop ?? undefined,
      logo_mobile: matchedOffer?.logo_mobile ?? undefined,
      logo_circle: matchedOffer?.logo_circle ?? undefined,
      logo: matchedOffer?.logo ?? undefined,
      banner: matchedOffer?.banner ?? undefined,
      banner_mobile: matchedOffer?.banner_mobile ?? undefined,
    },
    payout: conv.payout,
    sale_amount: conv.sale_amount,
    add_point: conv.add_point,
    payoutNew,
    catalog_policy_resolved: policyResolved,
  };

  if (params.adminPaidOnlyFrom) {
    // Project identical shape as adminPaidOnlyFactsProjection()
    out[ADMIN_PAID_ONLY_FACTS_KEY] = {
      conversion_status: conv.conversion_status,
      source: conv.source,
      offer_name: conv.offer_name,
      quest_synthetic_reward: conv.quest_synthetic_reward,
      datetime_conversion: conv.datetime_conversion,
      partner_status: conv.partner_status,
      partner_paid_at: conv.partner_paid_at,
      partner_approved_at: conv.partner_approved_at,
      partner_reversal_open_at: conv.partner_reversal_open_at,
    };
  }
  if (params.adminRewardRows) {
    out[ADMIN_PARTNER_REVERSAL_KEY] = conv.partner_reversal_open_at;
  }
  if (params.memberStatusWords) {
    out.member_hold = {
      flag_reason: conv.flag_reason,
      release_refused_reason: rawPayload?.release_refused_reason,
      hold_release: conv.hold_release,
      flagged: conv.flagged,
      partner_reversal_open_at: conv.partner_reversal_open_at,
    };
  }
  if (params.paidOnlyFrom) {
    out.member_paid_only = {
      conversion_status: conv.conversion_status,
      source: conv.source,
      offer_name: conv.offer_name,
      quest_synthetic_reward: conv.quest_synthetic_reward,
      datetime_conversion: conv.datetime_conversion,
      partner_status: conv.partner_status,
      partner_paid_at: conv.partner_paid_at,
      partner_approved_at: conv.partner_approved_at,
      partner_reversal_open_at: conv.partner_reversal_open_at,
    };
  }
  return out;
}
