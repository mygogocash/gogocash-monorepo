/**
 * #3114 slice 2 (D6): Payout & Point cash and the referral bonus as their own
 * record type, `payout_records`, with exact decimal amounts.
 *
 * Today these payouts live in `conversions` (offer names in
 * synthetic-payout-conversion.ts) and, for wallet rewards, in
 * `walletadjustments`. This file says which source rows are payouts and how
 * each becomes a record. Nothing reads `payout_records` yet. Two writers decide
 * through planPayoutRecord below: the founder-run sync
 * (scripts/sync-payout-records.ts) and, behind PAYOUT_RECORD_DUAL_WRITE_ENABLED,
 * each payout write path (payout-record-dual-write.ts, #3114 S2b).
 */
import mongoose, { Types } from 'mongoose';

import { REWARD_KINDS } from 'src/admin/rewards/reward-record';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { parseUserIdFromAffSub1 } from './conversion-user-id.util';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
  SYNTHETIC_PAYOUT_OFFER_NAMES,
} from './synthetic-payout-conversion';

export const PAYOUT_RECORDS_COLLECTION = 'payout_records';

export const PAYOUT_RECORD_TYPES = [
  'payout_point_cash',
  'referral_bonus',
] as const;
export type PayoutRecordType = (typeof PAYOUT_RECORD_TYPES)[number];

export const PAYOUT_RECORD_KINDS = [
  'create_reward',
  'quest_rank_prize',
  'legacy_reward',
  'referral_bonus',
  'wallet_giveaway',
  'wallet_prize',
  'wallet_compensation',
] as const;
export type PayoutRecordKind = (typeof PAYOUT_RECORD_KINDS)[number];

export const PAYOUT_RECORD_ORIGINS = [
  'conversions',
  'walletadjustments',
] as const;
export type PayoutRecordOrigin = (typeof PAYOUT_RECORD_ORIGINS)[number];

/** Created by the sync's apply step; a deploy never builds indexes. */
export const PAYOUT_RECORD_INDEXES = [
  {
    key: { origin_collection: 1, origin_id: 1 },
    name: 'uniq_payout_record_origin',
    unique: true,
  },
  {
    key: { user_id: 1, record_type: 1, occurred_at: 1 },
    name: 'payout_record_user_type_time',
    unique: false,
  },
] as const;

export type PayoutRecordDraft = {
  record_type: PayoutRecordType;
  kind: PayoutRecordKind;
  user_id: Types.ObjectId;
  amount: Types.Decimal128;
  currency: string;
  status: string;
  occurred_at: Date;
  origin_collection: PayoutRecordOrigin;
  origin_id: Types.ObjectId;
  origin_key?: string;
  source_conversion_id?: number;
};

export type PayoutSkipReason =
  | 'not_a_payout'
  | 'no_id'
  | 'no_member'
  | 'bad_amount'
  | 'bad_currency'
  | 'no_date'
  | 'not_a_credit'
  | 'no_reward_kind'
  | 'quarantined';

export type PayoutMapping =
  | { ok: true; draft: PayoutRecordDraft }
  | { ok: false; reason: PayoutSkipReason };

/** The conversions that are payouts: the two payout names or the quest flag. */
export const PAYOUT_CONVERSION_FILTER = {
  $or: [
    {
      offer_name: mongoose.trusted({ $in: [...SYNTHETIC_PAYOUT_OFFER_NAMES] }),
    },
    { quest_synthetic_reward: true },
  ],
};

export const PAYOUT_CONVERSION_PROJECTION = {
  _id: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  quest_payout_key: 1,
  provider_account: 1,
  reward_idempotency_key: 1,
  referral_bonus_payout_key: 1,
  referral_bonus_source_conversion_id: 1,
  user_id: 1,
  aff_sub1: 1,
  payout: 1,
  currency: 1,
  conversion_status: 1,
  datetime_conversion: 1,
  createdAt: 1,
} as const;

export const PAYOUT_WALLET_PROJECTION = {
  _id: 1,
  type: 1,
  reward_kind: 1,
  user_id: 1,
  amount: 1,
  currency: 1,
  createdAt: 1,
} as const;

type Row = Record<string, unknown>;

function objectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  return null;
}

/** The stored double as an exact decimal, or null when it is not a plain amount. */
function exactAmount(value: unknown): Types.Decimal128 | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const text = String(value);
  return /e/i.test(text) ? null : Types.Decimal128.fromString(text);
}

function currencyCode(value: unknown): string | null {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function validDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

/**
 * The status ingest writes for a postback it holds (QUARANTINE_STATUS in
 * involve/postback-attribution.ts). A held row keeps its payout name, so it is
 * never recorded. A literal, not an import from involve/, as conversion-status.ts
 * does for its quarantine lists.
 */
const HELD_CONVERSION_STATUS = 'quarantined';

export function payoutRecordFromConversion(row: Row): PayoutMapping {
  const referral = row.offer_name === REFERRAL_BONUS_OFFER_NAME;
  const quest =
    row.offer_name === QUEST_REWARD_OFFER_NAME ||
    row.quest_synthetic_reward === true;
  if (!referral && !quest) return { ok: false, reason: 'not_a_payout' };
  if (
    canonicalConversionStatus(row.conversion_status) === HELD_CONVERSION_STATUS
  ) {
    return { ok: false, reason: 'quarantined' };
  }
  const originId = objectId(row._id);
  if (!originId) return { ok: false, reason: 'no_id' };
  const userId =
    objectId(row.user_id) ??
    objectId(
      parseUserIdFromAffSub1(
        typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
      ),
    );
  if (!userId) return { ok: false, reason: 'no_member' };
  const amount = exactAmount(row.payout);
  if (!amount) return { ok: false, reason: 'bad_amount' };
  const currency = currencyCode(row.currency);
  if (!currency) return { ok: false, reason: 'bad_currency' };
  const occurredAt =
    validDate(row.datetime_conversion) ?? validDate(row.createdAt);
  if (!occurredAt) return { ok: false, reason: 'no_date' };
  const kind: PayoutRecordKind = referral
    ? 'referral_bonus'
    : typeof row.quest_payout_key === 'string' && row.quest_payout_key.trim()
      ? 'quest_rank_prize'
      : row.provider_account === 'admin-reward'
        ? 'create_reward'
        : 'legacy_reward';
  const originKey = [
    row.referral_bonus_payout_key,
    row.quest_payout_key,
    row.reward_idempotency_key,
  ].find((key): key is string => typeof key === 'string' && key.trim() !== '');
  const sourceConversionId = row.referral_bonus_source_conversion_id;
  return {
    ok: true,
    draft: {
      record_type: referral ? 'referral_bonus' : 'payout_point_cash',
      kind,
      user_id: userId,
      amount,
      currency,
      status: canonicalConversionStatus(row.conversion_status) || 'unknown',
      occurred_at: occurredAt,
      origin_collection: 'conversions',
      origin_id: originId,
      ...(originKey ? { origin_key: originKey } : {}),
      ...(referral &&
      typeof sourceConversionId === 'number' &&
      Number.isSafeInteger(sourceConversionId)
        ? { source_conversion_id: sourceConversionId }
        : {}),
    },
  };
}

export function payoutRecordFromWalletAdjustment(row: Row): PayoutMapping {
  if (row.type !== 'credit') return { ok: false, reason: 'not_a_credit' };
  const rewardKind =
    typeof row.reward_kind === 'string'
      ? row.reward_kind.trim().toLowerCase()
      : '';
  if (!(REWARD_KINDS as readonly string[]).includes(rewardKind)) {
    return { ok: false, reason: 'no_reward_kind' };
  }
  const originId = objectId(row._id);
  if (!originId) return { ok: false, reason: 'no_id' };
  const userId = objectId(row.user_id);
  if (!userId) return { ok: false, reason: 'no_member' };
  const amount = exactAmount(row.amount);
  if (!amount) return { ok: false, reason: 'bad_amount' };
  const currency = currencyCode(row.currency);
  if (!currency) return { ok: false, reason: 'bad_currency' };
  const occurredAt = validDate(row.createdAt);
  if (!occurredAt) return { ok: false, reason: 'no_date' };
  return {
    ok: true,
    draft: {
      record_type: 'payout_point_cash',
      kind: `wallet_${rewardKind}` as PayoutRecordKind,
      user_id: userId,
      amount,
      currency,
      status: 'approved',
      occurred_at: occurredAt,
      origin_collection: 'walletadjustments',
      origin_id: originId,
    },
  };
}

/** Money facts only. Kind and status move by their own compare-and-set. */
function sameMoneyFacts(draft: PayoutRecordDraft, record: Row): boolean {
  return (
    String(record.record_type) === draft.record_type &&
    String(record.currency) === draft.currency &&
    String(record.user_id) === draft.user_id.toHexString() &&
    String(record.amount) === draft.amount.toString() &&
    record.occurred_at instanceof Date &&
    record.occurred_at.getTime() === draft.occurred_at.getTime()
  );
}

/**
 * #3114 S2b: what one source row asks of its record. The S2a sync and the S2b
 * dual-write both decide here, so the two can never disagree. A payout with no
 * record is inserted; a record whose money facts differ is a conflict, reported
 * and never overwritten; otherwise its status and kind follow the source, each
 * by compare-and-set. A source ingest holds moves an existing record to
 * quarantined and is never inserted. Any other skip writes nothing.
 */
export type PayoutRecordPlan =
  | { action: 'insert'; draft: PayoutRecordDraft }
  | { action: 'conflict' }
  | {
      action: 'move';
      status: { from: string; to: string } | null;
      kind: { from: string; to: PayoutRecordKind } | null;
    }
  | { action: 'unchanged' }
  | { action: 'none'; reason: PayoutSkipReason };

export function planPayoutRecord(
  mapped: PayoutMapping,
  record: Row | null | undefined,
): PayoutRecordPlan {
  if (mapped.ok === false) {
    if (
      mapped.reason === 'quarantined' &&
      record &&
      String(record.status) !== HELD_CONVERSION_STATUS
    ) {
      return {
        action: 'move',
        status: { from: String(record.status), to: HELD_CONVERSION_STATUS },
        kind: null,
      };
    }
    return { action: 'none', reason: mapped.reason };
  }
  const { draft } = mapped;
  if (!record) return { action: 'insert', draft };
  if (!sameMoneyFacts(draft, record)) return { action: 'conflict' };
  const status =
    String(record.status) === draft.status
      ? null
      : { from: String(record.status), to: draft.status };
  const kind =
    String(record.kind) === draft.kind
      ? null
      : { from: String(record.kind), to: draft.kind };
  return status || kind
    ? { action: 'move', status, kind }
    : { action: 'unchanged' };
}

/** The record a move targets: its source collection and source row id. */
export type PayoutRecordOriginRef = {
  origin_collection: unknown;
  origin_id: unknown;
};

/** The insert: an upsert on the origin that writes the money facts once. */
export function payoutRecordInsert(draft: PayoutRecordDraft, now: Date) {
  return {
    filter: {
      origin_collection: draft.origin_collection,
      origin_id: draft.origin_id,
    },
    update: mongoose.trusted({
      $setOnInsert: { ...draft, first_synced_at: now, last_synced_at: now },
    }),
  };
}

/** A status move: a compare-and-set on the status the record was read with. */
export function payoutRecordStatusMove(
  origin: PayoutRecordOriginRef,
  from: string,
  to: string,
  now: Date,
) {
  return {
    filter: {
      origin_collection: origin.origin_collection,
      origin_id: origin.origin_id,
      status: from,
    },
    update: mongoose.trusted({ $set: { status: to, last_synced_at: now } }),
  };
}

/** A kind move: a compare-and-set on the kind the record was read with. */
export function payoutRecordKindMove(
  origin: PayoutRecordOriginRef,
  from: string,
  to: PayoutRecordKind,
  now: Date,
) {
  return {
    filter: {
      origin_collection: origin.origin_collection,
      origin_id: origin.origin_id,
      kind: from,
    },
    update: mongoose.trusted({ $set: { kind: to, last_synced_at: now } }),
  };
}

/** Exact sum of plain decimal strings (no exponent), for the parity report. */
export class DecimalSum {
  private units = 0n;
  private scale = 0;

  add(value: { toString(): string } | string): void {
    const text = String(value);
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) throw new Error(`not a plain decimal: ${text}`);
    const fraction = match[3] ?? '';
    if (fraction.length > this.scale) {
      this.units *= 10n ** BigInt(fraction.length - this.scale);
      this.scale = fraction.length;
    }
    const digits = BigInt(`${match[2]}${fraction.padEnd(this.scale, '0')}`);
    this.units += match[1] === '-' ? -digits : digits;
  }

  toString(): string {
    const negative = this.units < 0n;
    const text = (negative ? -this.units : this.units)
      .toString()
      .padStart(this.scale + 1, '0');
    const whole = this.scale === 0 ? text : text.slice(0, -this.scale);
    const fraction =
      this.scale === 0 ? '' : text.slice(-this.scale).replace(/0+$/, '');
    return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
  }
}
