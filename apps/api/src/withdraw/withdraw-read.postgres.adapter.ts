import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import { isManualCatalogConversion } from './conversion-offer-identity.util';
import { affSub1ForUserId } from './conversion-user-id.util';
import { isHeldOrderExclusionEnabled } from './held-order-withdrawable';
import {
  resolveConversionUpsizeMaxCap,
  upsizeMaxCapEnforceFromEnv,
} from './upsize-max-cap';
import { offCapOf } from './withdraw-conversion-cap';
import {
  WithdrawReadPort,
  type MyCashbackAccountLeanRow,
  type WalletAdjustmentLeanRow,
  type WithdrawableConversionRow,
  type WithdrawFeeRateRow,
  type WithdrawLeanRow,
  type WithdrawMemberRow,
} from './withdraw-read.port';
import { WITHDRAW_RESERVED_STATUSES } from './withdraw-status';

type MemberSqlRow = {
  id: string;
  username: string;
  email: string;
  country: string | null;
  market: string | null;
  mobile: string | null;
  wallet_frozen: boolean | null;
  credit_score: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type MemberLinkSqlRow = {
  user_id: string;
  mycashback_id: string;
};

type FeeRateSqlRow = {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_raw: string | null;
  fee_withdraw_thb: string | null;
  fee_withdraw_thb_raw: string | null;
  fee_withdraw_usd: string | null;
  fee_withdraw_usd_raw: string | null;
  minimum_withdraw: string | null;
  minimum_withdraw_thb: string | null;
  minimum_withdraw_usd: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  global_max_cap_percent: string | null;
  global_max_cap_amount: string | null;
  global_max_cap_currency: string | null;
  global_withdraw_fee: string | null;
  global_minimum_withdraw: string | null;
  global_withdraw_currency: string | null;
  withdraw_processing_days_min: number | null;
  withdraw_processing_days_max: number | null;
  referral_bonus_percent: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  extra: Record<string, unknown> | null;
};

type ConversionSqlRow = {
  id: string;
  id_kind: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  aff_sub1: string | null;
  conversion_id: string;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  offer_id: string;
  offer_id_raw: unknown;
  source: string | null;
  source_kind: string | null;
  catalog_offer_id: string | null;
  catalog_offer_source: string | null;
  attribution_source: string | null;
  catalog_max_cap: string | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  original_currency: string | null;
  currency: string;
  conversion_status: string;
  conversion_status_raw: unknown;
  payout: string;
  sale_amount: string;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  partner_status: string | null;
  partner_approved_at_utc: string | null;
  partner_paid_at_utc: string | null;
  partner_reversal_open_at_utc: string | null;
  upsize_window_matched: boolean | null;
  upsize_window_matched_is_null: boolean | null;
  upsize_max_cap_snapshot: string | null;
  upsize_snapshot_at_utc: string | null;
  terms_fee_percent: string | null;
  terms_fee_percent_is_null: boolean | null;
  terms_max_cap: string | null;
  terms_member_rate: string | null;
  terms_snapshot_at_utc: string | null;
  locked_cashback: string | null;
  locked_payout: string | null;
  locked_at_utc: string | null;
  quest_synthetic_reward: boolean | null;
  offer_name: string;
  flagged: boolean | null;
  flag_reason: string | null;
  flag_source: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type OfferSqlRow = {
  id: string;
  offer_id: string | null;
  offer_id_raw: unknown;
  offer_name: string;
  source: string | null;
  max_cap: string | null;
  upsize_max_cap: string | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type WithdrawSqlRow = {
  id: string;
  user_id: string;
  user_id_kind: string | null;
  status: string;
  status_kind: string | null;
  currency: string;
  amount_total: string;
  amount_total_raw: unknown;
  amount_net: string;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  percent_fee: string;
  method: string;
  mycashback_id: string[] | null;
  mycashback_voided_at_utc: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type WalletAdjSqlRow = {
  id: string;
  user_id: string;
  type: string;
  amount: string;
  currency: string | null;
  reason: string;
  admin_id: string;
  admin_name: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type MyCashbackSqlRow = {
  id: string;
  buyer_id: string | null;
  buyer_token: string | null;
  balance_stored: boolean;
  stored_null_keys?: string[] | null;
};

type MyCashbackBalanceSqlRow = {
  user_mycashback_id: string;
  amount: string | null;
  currency: string | null;
};

const APPROVED_TOLERANT_RE = /^\s*(approved|paid)\s*$/i;

function matchesApprovedStatusTolerant(statusVal: unknown): boolean {
  if (typeof statusVal === 'string')
    return APPROVED_TOLERANT_RE.test(statusVal);
  if (Array.isArray(statusVal)) {
    return statusVal.some(
      (item) => typeof item === 'string' && APPROVED_TOLERANT_RE.test(item),
    );
  }
  return false;
}

function matchesApprovedStatusExact(statusVal: unknown): boolean {
  if (statusVal === 'approved' || statusVal === 'paid') return true;
  if (Array.isArray(statusVal)) {
    return statusVal.some((item) => item === 'approved' || item === 'paid');
  }
  return false;
}

function matchesConfirmedAfterCutover(
  row: Record<string, unknown>,
  paidOnlyFrom: Date,
): boolean {
  if (row.partner_reversal_open_at instanceof Date) return true;
  const src = row.source;
  if (src !== 'involve' && src !== null && src !== undefined) return true;
  if (row.quest_synthetic_reward === true) return true;
  if (
    row.offer_name === 'reward_conversion_quest' ||
    row.offer_name === 'referral_bonus_conversion'
  ) {
    return true;
  }
  if (row.partner_paid_at !== null && row.partner_paid_at !== undefined) {
    return true;
  }
  if (row.partner_status === 'paid') return true;
  if (row.conversion_status === 'paid') return true;

  const fromMs = paidOnlyFrom.getTime();
  if (row.partner_approved_at instanceof Date) {
    return row.partner_approved_at.getTime() < fromMs;
  }
  if (row.datetime_conversion instanceof Date) {
    return row.datetime_conversion.getTime() < fromMs;
  }
  return true;
}

function mapMemberRow(
  row: MemberSqlRow,
  links: MemberLinkSqlRow[],
): WithdrawMemberRow {
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    username: row.username,
    email: row.email,
    market: row.market ?? 'TH',
    wallet_frozen: row.wallet_frozen ?? false,
    mycashback_linked_ids: links.map(
      (l) => new Types.ObjectId(l.mycashback_id),
    ),
  };

  if (row.country !== null) out.country = row.country;
  if (row.mobile !== null) out.mobile = row.mobile;
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__id_kind') continue;
    out[k] = v;
  }

  if (row.credit_score !== null) {
    out.credit_score = Number(row.credit_score);
  } else if (raw && 'credit_score' in raw) {
    out.credit_score = Number(raw.credit_score);
  }

  return out as unknown as WithdrawMemberRow;
}

function mapFeeRateRow(row: FeeRateSqlRow): WithdrawFeeRateRow {
  const extra = row.extra ?? {};
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    withdraw_regions: Array.isArray(row.withdraw_regions)
      ? row.withdraw_regions
      : [],
    global_max_cap_mode: row.global_max_cap_mode ?? 'percent',
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw') continue;
    out[k] = v;
  }

  if (row.system !== null) out.system = Number(row.system);
  else if (row.system_raw !== null) out.system = Number(row.system_raw);

  if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
  else if (row.max_cap_raw !== null) out.max_cap = Number(row.max_cap_raw);

  if (row.fee_withdraw_thb !== null) {
    out.fee_withdraw_thb = Number(row.fee_withdraw_thb);
  } else if (row.fee_withdraw_thb_raw !== null) {
    out.fee_withdraw_thb = Number(row.fee_withdraw_thb_raw);
  }

  if (row.fee_withdraw_usd !== null) {
    out.fee_withdraw_usd = Number(row.fee_withdraw_usd);
  } else if (row.fee_withdraw_usd_raw !== null) {
    out.fee_withdraw_usd = Number(row.fee_withdraw_usd_raw);
  }

  if (row.minimum_withdraw !== null) {
    out.minimum_withdraw = Number(row.minimum_withdraw);
  }
  if (row.minimum_withdraw_thb !== null) {
    out.minimum_withdraw_thb = Number(row.minimum_withdraw_thb);
  }
  if (row.minimum_withdraw_usd !== null) {
    out.minimum_withdraw_usd = Number(row.minimum_withdraw_usd);
  }
  if (row.global_max_cap_percent !== null) {
    out.global_max_cap_percent = Number(row.global_max_cap_percent);
  }
  if (row.global_max_cap_amount !== null) {
    out.global_max_cap_amount = Number(row.global_max_cap_amount);
  }
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  if (row.global_withdraw_fee !== null) {
    out.global_withdraw_fee = Number(row.global_withdraw_fee);
  }
  if (row.global_minimum_withdraw !== null) {
    out.global_minimum_withdraw = Number(row.global_minimum_withdraw);
  }
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  if (row.withdraw_processing_days_min !== null) {
    out.withdraw_processing_days_min = Number(row.withdraw_processing_days_min);
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = Number(row.withdraw_processing_days_max);
  }
  if (row.referral_bonus_percent !== null) {
    out.referral_bonus_percent = Number(row.referral_bonus_percent);
  }
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }

  return out as unknown as WithdrawFeeRateRow;
}

function mapConversionBase(row: ConversionSqlRow): Record<string, unknown> {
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
    if (k === '__raw') continue;
    out[k] = v;
  }

  if (!absent.has('user_id')) {
    if (row.user_id_kind === 'text' && row.user_id_raw !== null) {
      out.user_id = row.user_id_raw;
    } else if (row.user_id !== null) {
      out.user_id = new Types.ObjectId(row.user_id);
    } else if (nulls.has('user_id')) {
      out.user_id = null;
    }
  }
  if (!absent.has('aff_sub1') && row.aff_sub1 !== null) {
    out.aff_sub1 = row.aff_sub1;
  }
  if (!absent.has('conversion_id')) {
    if (row.conversion_id_kind === 'text' && row.conversion_id_raw !== null) {
      out.conversion_id = row.conversion_id_raw;
    } else {
      out.conversion_id = Number(row.conversion_id);
    }
  }
  if (!absent.has('offer_id')) {
    if (row.offer_id_raw !== null) out.offer_id = row.offer_id_raw;
    else out.offer_id = Number(row.offer_id);
  }
  if (!absent.has('source')) {
    if (row.source_kind === 'null' || nulls.has('source')) out.source = null;
    else if (row.source !== null) out.source = row.source;
  }
  if (!absent.has('catalog_offer_id')) {
    if (raw && 'catalog_offer_id' in raw) {
      out.catalog_offer_id = raw.catalog_offer_id;
    } else if (row.catalog_offer_id !== null) {
      out.catalog_offer_id = Number(row.catalog_offer_id);
    } else if (nulls.has('catalog_offer_id')) {
      out.catalog_offer_id = null;
    }
  }
  if (!absent.has('catalog_offer_source')) {
    if (row.catalog_offer_source !== null) {
      out.catalog_offer_source = row.catalog_offer_source;
    } else if (nulls.has('catalog_offer_source')) {
      out.catalog_offer_source = null;
    }
  }
  if (!absent.has('attribution_source')) {
    if (row.attribution_source !== null) {
      out.attribution_source = row.attribution_source;
    } else if (nulls.has('attribution_source')) {
      out.attribution_source = null;
    }
  }
  if (!absent.has('catalog_max_cap')) {
    if (row.catalog_max_cap !== null) {
      out.catalog_max_cap = Number(row.catalog_max_cap);
    } else if (nulls.has('catalog_max_cap')) {
      out.catalog_max_cap = null;
    }
  }
  if (!absent.has('catalog_currency') && row.catalog_currency !== null) {
    out.catalog_currency = row.catalog_currency;
  }
  if (
    !absent.has('catalog_policy_version') &&
    row.catalog_policy_version !== null
  ) {
    out.catalog_policy_version = Number(row.catalog_policy_version);
  }
  if (!absent.has('original_currency') && row.original_currency !== null) {
    out.original_currency = row.original_currency;
  }
  if (!absent.has('currency')) {
    out.currency = row.currency;
  }
  if (!absent.has('conversion_status')) {
    if (row.conversion_status_raw !== null) {
      out.conversion_status = row.conversion_status_raw;
    } else {
      out.conversion_status = row.conversion_status;
    }
  }
  if (!absent.has('payout')) out.payout = Number(row.payout);
  if (!absent.has('sale_amount')) out.sale_amount = Number(row.sale_amount);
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
  if (!absent.has('partner_status') && row.partner_status !== null) {
    out.partner_status = row.partner_status;
  }
  if (
    !absent.has('partner_approved_at') &&
    row.partner_approved_at_utc !== null
  ) {
    out.partner_approved_at = new Date(row.partner_approved_at_utc);
  }
  if (!absent.has('partner_paid_at')) {
    if (row.partner_paid_at_utc !== null) {
      out.partner_paid_at = new Date(row.partner_paid_at_utc);
    } else if (nulls.has('partner_paid_at')) {
      out.partner_paid_at = null;
    }
  }
  if (
    !absent.has('partner_reversal_open_at') &&
    row.partner_reversal_open_at_utc !== null
  ) {
    out.partner_reversal_open_at = new Date(row.partner_reversal_open_at_utc);
  }
  if (!absent.has('upsize_window_matched')) {
    if (row.upsize_window_matched_is_null) {
      out.upsize_window_matched = null;
    } else if (row.upsize_window_matched !== null) {
      out.upsize_window_matched = row.upsize_window_matched;
    }
  }
  if (
    !absent.has('upsize_max_cap_snapshot') &&
    row.upsize_max_cap_snapshot !== null
  ) {
    out.upsize_max_cap_snapshot = Number(row.upsize_max_cap_snapshot);
  }
  if (
    !absent.has('upsize_snapshot_at') &&
    row.upsize_snapshot_at_utc !== null
  ) {
    out.upsize_snapshot_at = new Date(row.upsize_snapshot_at_utc);
  }
  if (!absent.has('terms_fee_percent')) {
    if (row.terms_fee_percent_is_null) {
      out.terms_fee_percent = null;
    } else if (row.terms_fee_percent !== null) {
      out.terms_fee_percent = Number(row.terms_fee_percent);
    }
  }
  if (!absent.has('terms_max_cap') && row.terms_max_cap !== null) {
    out.terms_max_cap = Number(row.terms_max_cap);
  }
  if (!absent.has('terms_member_rate') && row.terms_member_rate !== null) {
    out.terms_member_rate = Number(row.terms_member_rate);
  }
  if (!absent.has('terms_snapshot_at') && row.terms_snapshot_at_utc !== null) {
    out.terms_snapshot_at = new Date(row.terms_snapshot_at_utc);
  }
  if (!absent.has('locked_cashback') && row.locked_cashback !== null) {
    out.locked_cashback = Number(row.locked_cashback);
  }
  if (!absent.has('locked_payout') && row.locked_payout !== null) {
    out.locked_payout = Number(row.locked_payout);
  }
  if (!absent.has('locked_at') && row.locked_at_utc !== null) {
    out.locked_at = new Date(row.locked_at_utc);
  }
  if (
    !absent.has('quest_synthetic_reward') &&
    row.quest_synthetic_reward !== null
  ) {
    out.quest_synthetic_reward = row.quest_synthetic_reward;
  }
  if (!absent.has('offer_name')) out.offer_name = row.offer_name;
  if (!absent.has('flagged') && row.flagged !== null) {
    out.flagged = row.flagged;
  }
  if (!absent.has('flag_reason') && row.flag_reason !== null) {
    out.flag_reason = row.flag_reason;
  }
  if (!absent.has('flag_source') && row.flag_source !== null) {
    out.flag_source = row.flag_source;
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absent.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

function mapOfferRow(row: OfferSqlRow): Record<string, unknown> {
  const extra = row.extra ?? {};
  const absent = new Set(
    Array.isArray(extra.__absent_keys) ? extra.__absent_keys.map(String) : [],
  );
  const nulls = new Set(row.stored_null_keys ?? []);

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__absent_keys') continue;
    out[k] = v;
  }
  if (!absent.has('offer_id')) {
    if (row.offer_id_raw !== null) out.offer_id = row.offer_id_raw;
    else if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  }
  if (!absent.has('offer_name')) out.name = row.offer_name;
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
  return out;
}

function mapWithdrawRow(row: WithdrawSqlRow): WithdrawLeanRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw') continue;
    out[k] = v;
  }
  if (!absent.has('user_id')) {
    out.user_id = new Types.ObjectId(row.user_id);
  }
  if (!absent.has('status')) out.status = row.status;
  if (!absent.has('currency')) out.currency = row.currency;
  if (!absent.has('amount_total')) {
    out.amount_total =
      row.amount_total_raw !== null
        ? row.amount_total_raw
        : Number(row.amount_total);
  }
  if (!absent.has('amount_net')) {
    out.amount_net =
      row.amount_net_kind === 'text' && row.amount_net_raw !== null
        ? row.amount_net_raw
        : Number(row.amount_net);
  }
  if (!absent.has('percent_fee')) out.percent_fee = Number(row.percent_fee);
  if (!absent.has('method')) out.method = row.method;
  if (!absent.has('mycashback_id')) {
    if (row.mycashback_id !== null) {
      out.mycashback_id = row.mycashback_id.map((id) => new Types.ObjectId(id));
    } else if (nulls.has('mycashback_id')) {
      out.mycashback_id = null;
    }
  }
  if (!absent.has('mycashback_voided_at')) {
    if (row.mycashback_voided_at_utc !== null) {
      out.mycashback_voided_at = new Date(row.mycashback_voided_at_utc);
    } else if (nulls.has('mycashback_voided_at')) {
      out.mycashback_voided_at = null;
    }
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absent.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out as WithdrawLeanRow;
}

function mapWalletAdjRow(row: WalletAdjSqlRow): WalletAdjustmentLeanRow {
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
    if (k === '__raw' || k === '__user_id_kind') continue;
    out[k] = v;
  }
  if (!absent.has('currency')) {
    if (row.currency !== null) out.currency = row.currency;
    else if (nulls.has('currency')) out.currency = null;
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absent.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out as unknown as WalletAdjustmentLeanRow;
}

/** PostgreSQL adapter for {@link WithdrawReadPort} via direct `pg` SQL. */
@Injectable()
export class PostgresWithdrawReadAdapter extends WithdrawReadPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly userMcbLinksTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly myCashbacksTable: PgRawSql;
  private readonly myCashbackBalancesTable: PgRawSql;

  constructor(connection: PgConnection, schemaName?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schemaName);
    this.userMcbLinksTable = pgTable('user_mycashback_links', schemaName);
    this.feeRatesTable = pgTable('fee_rates', schemaName);
    this.conversionsTable = pgTable('conversions', schemaName);
    this.offersTable = pgTable('offers', schemaName);
    this.withdrawsTable = pgTable('withdraws', schemaName);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schemaName);
    this.myCashbacksTable = pgTable('user_mycashbacks', schemaName);
    this.myCashbackBalancesTable = pgTable(
      'user_mycashback_balances',
      schemaName,
    );
  }

  async findMember(memberId: string): Promise<WithdrawMemberRow | null> {
    const idHex = new Types.ObjectId(memberId).toHexString();
    const row = await this.db.queryOne<MemberSqlRow>(
      pgSql`SELECT
              id, username, email, country, market, mobile, wallet_frozen,
              credit_score::text,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_null_keys, extra
            FROM ${this.usersTable}
            WHERE id = ${idHex}
              AND (extra IS NULL OR extra->>'__id_kind' IS DISTINCT FROM 'text')
            LIMIT 1`,
    );
    if (!row) return null;
    const links = await this.db.query<MemberLinkSqlRow>(
      pgSql`SELECT user_id, mycashback_id
            FROM ${this.userMcbLinksTable}
            WHERE user_id = ${idHex}
            ORDER BY array_index ASC`,
    );
    return mapMemberRow(row, links);
  }

  async findFeeRate(): Promise<WithdrawFeeRateRow | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT
              id, system::text, system_stored, system_raw,
              max_cap::text, max_cap_stored, max_cap_raw,
              fee_withdraw_thb::text, fee_withdraw_thb_raw,
              fee_withdraw_usd::text, fee_withdraw_usd_raw,
              minimum_withdraw::text, minimum_withdraw_thb::text, minimum_withdraw_usd::text,
              withdraw_regions, global_max_cap_mode,
              global_max_cap_percent::text, global_max_cap_amount::text, global_max_cap_currency,
              global_withdraw_fee::text, global_minimum_withdraw::text, global_withdraw_currency,
              withdraw_processing_days_min, withdraw_processing_days_max,
              referral_bonus_percent::text,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              extra
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? mapFeeRateRow(row) : null;
  }

  async withdrawableConversions(
    memberId: Types.ObjectId,
    paidOnlyFrom: Date | null,
    feeMaxCap: number,
  ): Promise<WithdrawableConversionRow[]> {
    const memberHex = memberId.toHexString();
    const affSub = affSub1ForUserId(memberId);
    const heldExcluded = isHeldOrderExclusionEnabled();
    const enforceFrom = upsizeMaxCapEnforceFromEnv();
    const offCap = offCapOf(feeMaxCap);

    const rows = await this.db.query<ConversionSqlRow>(
      pgSql`SELECT
              id, id_kind, user_id, user_id_kind, user_id_raw, aff_sub1,
              conversion_id::text, conversion_id_kind, conversion_id_raw,
              offer_id::text, offer_id_raw, source, source_kind,
              catalog_offer_id::text, catalog_offer_source, attribution_source,
              catalog_max_cap::text, catalog_currency, catalog_policy_version,
              original_currency, currency, conversion_status, conversion_status_raw,
              payout::text, sale_amount::text,
              to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
              datetime_conversion_kind, datetime_conversion_raw,
              partner_status,
              to_char(partner_approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_approved_at_utc,
              to_char(partner_paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_paid_at_utc,
              to_char(partner_reversal_open_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_reversal_open_at_utc,
              upsize_window_matched, upsize_window_matched_is_null,
              upsize_max_cap_snapshot::text,
              to_char(upsize_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS upsize_snapshot_at_utc,
              terms_fee_percent::text, terms_fee_percent_is_null,
              terms_max_cap::text, terms_member_rate::text,
              to_char(terms_snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS terms_snapshot_at_utc,
              locked_cashback::text, locked_payout::text,
              to_char(locked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS locked_at_utc,
              quest_synthetic_reward, offer_name,
              flagged, flag_reason, flag_source,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.conversionsTable}
            WHERE (
              (user_id = ${memberHex} AND (user_id_kind IS NULL OR user_id_kind = 'objectid'))
              OR aff_sub1 = ${affSub}
            )
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );

    const eligibleBase = rows.map(mapConversionBase).filter((conv) => {
      const byUserId =
        conv.user_id instanceof Types.ObjectId && conv.user_id.equals(memberId);
      const byAffSub1 = conv.aff_sub1 === affSub;

      const branchUser =
        byUserId && matchesApprovedStatusTolerant(conv.conversion_status);
      const branchAff =
        byAffSub1 && matchesApprovedStatusExact(conv.conversion_status);

      if (!branchUser && !branchAff) return false;
      if (
        paidOnlyFrom !== null &&
        !matchesConfirmedAfterCutover(conv, paidOnlyFrom)
      ) {
        return false;
      }
      if (
        heldExcluded &&
        conv.flagged === true &&
        !(conv.partner_reversal_open_at instanceof Date)
      ) {
        return false;
      }
      return true;
    });

    if (eligibleBase.length === 0) return [];

    // Load offers to resolve `$lookup` matching `(COALESCE(source, 'involve'), offer_id)`.
    const allOffers = await this.db.query<OfferSqlRow>(
      pgSql`SELECT
              id, offer_id::text, offer_id_raw, offer_name, source, max_cap::text,
              upsize_max_cap::text, upsize_start_date, upsize_end_date,
              upsize_start_time, upsize_end_time,
              stored_null_keys, extra
            FROM ${this.offersTable}
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    const mappedOffers = allOffers.map(mapOfferRow);

    const findMatchedOffer = (
      oid: unknown,
      src: unknown,
    ): Record<string, unknown> | undefined => {
      if (oid === undefined) return undefined;
      for (const offer of mappedOffers) {
        const offerSrc = offer.source ?? 'involve';
        if (offerSrc === src && offer.offer_id === oid) {
          return offer;
        }
      }
      return undefined;
    };

    return eligibleBase.map((conv) => {
      const lookupOid = conv.catalog_offer_id ?? conv.offer_id;
      const lookupSrc = conv.catalog_offer_source ?? conv.source ?? 'involve';
      const matchedOffer = findMatchedOffer(lookupOid, lookupSrc);

      const out: Record<string, unknown> = { ...conv };
      if (matchedOffer) {
        out.offer = matchedOffer;
      }

      const isManual = isManualCatalogConversion(conv);
      let maxCap: unknown;
      if (isManual) {
        if (typeof conv.catalog_max_cap === 'number') {
          maxCap = conv.catalog_max_cap > 0 ? conv.catalog_max_cap : offCap;
        } else {
          maxCap = null;
        }
      } else {
        const upsizeCap = enforceFrom
          ? resolveConversionUpsizeMaxCap({
              conversion: conv,
              offer: matchedOffer,
              enforceFrom,
            })
          : null;
        if (upsizeCap !== null) {
          maxCap = upsizeCap;
        } else if (matchedOffer && typeof matchedOffer.max_cap === 'number') {
          maxCap = matchedOffer.max_cap > 0 ? matchedOffer.max_cap : offCap;
        } else {
          maxCap = feeMaxCap;
        }
      }
      out.max_cap = maxCap;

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
      out.catalog_policy_resolved = policyResolved;

      return out as WithdrawableConversionRow;
    });
  }

  async reservedWithdrawals(
    memberId: Types.ObjectId,
  ): Promise<WithdrawLeanRow[]> {
    const memberHex = memberId.toHexString();
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT
              id, user_id, user_id_kind, status, status_kind, currency,
              amount_total::text, amount_total_raw,
              amount_net::text, amount_net_kind, amount_net_raw,
              percent_fee::text, method, mycashback_id,
              to_char(mycashback_voided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mycashback_voided_at_utc,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.withdrawsTable}
            WHERE user_id = ${memberHex}
              AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
              AND NOT ('mycashback_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
              AND NOT ('mycashback_id' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
              AND mycashback_id = '{}'::text[]
              AND status = ANY(${[...WITHDRAW_RESERVED_STATUSES]}::text[])
              AND status_kind IS NULL
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapWithdrawRow);
  }

  async walletAdjustments(
    memberId: Types.ObjectId,
  ): Promise<WalletAdjustmentLeanRow[]> {
    const memberHex = memberId.toHexString();
    const rows = await this.db.query<WalletAdjSqlRow>(
      pgSql`SELECT
              id, user_id, type, amount::text, currency, reason,
              admin_id, admin_name, idempotency_key, idempotency_effect_hash,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ${memberHex}
              AND (extra IS NULL OR extra->>'__user_id_kind' IS DISTINCT FROM 'text')
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map(mapWalletAdjRow);
  }

  async findMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackAccountLeanRow | null> {
    const idHex = new Types.ObjectId(accountId).toHexString();
    const row = await this.db.queryOne<MyCashbackSqlRow>(
      pgSql`SELECT id, buyer_id, buyer_token, balance_stored
            FROM ${this.myCashbacksTable}
            WHERE id = ${idHex}
            LIMIT 1`,
    );
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.buyer_id !== null) out.buyerId = row.buyer_id;
    if (row.buyer_token !== null) out.buyerToken = row.buyer_token;
    if (row.balance_stored) {
      const entries = await this.db.query<MyCashbackBalanceSqlRow>(
        pgSql`SELECT user_mycashback_id, amount::text, currency
              FROM ${this.myCashbackBalancesTable}
              WHERE user_mycashback_id = ${idHex}
              ORDER BY array_index ASC`,
      );
      out.balance = entries.map((e) => ({
        ...(e.amount !== null ? { amount: Number(e.amount) } : {}),
        ...(e.currency !== null ? { currency: e.currency } : {}),
      }));
    }
    return out as unknown as MyCashbackAccountLeanRow;
  }

  async findMyCashbackOwner(
    accountId: Types.ObjectId | string,
  ): Promise<WithdrawMemberRow | null> {
    if (!buildMyCashbackLinkOwnerFilter(accountId)) return null;
    const targetHex =
      accountId instanceof Types.ObjectId
        ? accountId.toHexString()
        : new Types.ObjectId(accountId).toHexString();

    const row = await this.db.queryOne<MemberSqlRow>(
      pgSql`SELECT
              u.id, u.username, u.email, u.country, u.market, u.mobile, u.wallet_frozen,
              u.credit_score::text,
              to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(u.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              u.stored_null_keys, u.extra
            FROM ${this.usersTable} u
            WHERE EXISTS (
              SELECT 1
              FROM ${this.userMcbLinksTable} l
              WHERE l.user_id = u.id
                AND l.mycashback_id = ${targetHex}
            )
            LIMIT 1`,
    );
    if (!row) return null;
    const links = await this.db.query<MemberLinkSqlRow>(
      pgSql`SELECT user_id, mycashback_id
            FROM ${this.userMcbLinksTable}
            WHERE user_id = ${row.id}
            ORDER BY array_index ASC`,
    );
    return mapMemberRow(row, links);
  }

  async myCashbackAccounts(
    accountIds: Types.ObjectId[],
  ): Promise<MyCashbackAccountLeanRow[]> {
    if (accountIds.length === 0) return [];
    const hexes = accountIds.map((id) => id.toHexString());
    const rows = await this.db.query<MyCashbackSqlRow>(
      pgSql`SELECT id, buyer_id, buyer_token, balance_stored
            FROM ${this.myCashbacksTable}
            WHERE id = ANY(${hexes}::text[])`,
    );
    if (rows.length === 0) return [];
    const entries = await this.db.query<MyCashbackBalanceSqlRow>(
      pgSql`SELECT user_mycashback_id, amount::text, currency
            FROM ${this.myCashbackBalancesTable}
            WHERE user_mycashback_id = ANY(${hexes}::text[])
            ORDER BY user_mycashback_id COLLATE "C" ASC, array_index ASC`,
    );
    const byOwner = new Map<string, Array<Record<string, unknown>>>();
    for (const e of entries) {
      const list = byOwner.get(e.user_mycashback_id) ?? [];
      list.push({
        ...(e.amount !== null ? { amount: Number(e.amount) } : {}),
        ...(e.currency !== null ? { currency: e.currency } : {}),
      });
      byOwner.set(e.user_mycashback_id, list);
    }
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      if (row.buyer_id !== null) out.buyerId = row.buyer_id;
      if (row.buyer_token !== null) out.buyerToken = row.buyer_token;
      if (row.balance_stored) {
        out.balance = byOwner.get(row.id) ?? [];
      }
      return out as unknown as MyCashbackAccountLeanRow;
    });
  }

  async myCashbackReservedWithdrawals(
    accountIds: Types.ObjectId[],
  ): Promise<WithdrawLeanRow[]> {
    if (accountIds.length === 0) return [];
    const hexes = accountIds.map((id) => id.toHexString());
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT
              id, user_id, user_id_kind, status, status_kind, currency,
              amount_total::text, amount_total_raw,
              amount_net::text, amount_net_kind, amount_net_raw,
              percent_fee::text, method, mycashback_id,
              to_char(mycashback_voided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mycashback_voided_at_utc,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.withdrawsTable}
            WHERE mycashback_id && ${hexes}::text[]
              AND status = ANY(${[...WITHDRAW_RESERVED_STATUSES]}::text[])
              AND status_kind IS NULL
              AND mycashback_voided_at IS NULL
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapWithdrawRow);
  }
}
