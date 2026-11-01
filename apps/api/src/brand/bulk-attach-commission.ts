/**
 * Commission math for Impact bulk CSV attach.
 * Mirrors admin `applyPlatformFee`: net = raw × (1 − fee/100), cut to 2
 * decimals, never rounded (#3106).
 * Fee comes from FeeRate.system (Fee Structure); 30 is the fallback.
 */

import { cutMoney2 } from 'src/withdraw/cut-money';

export const DEFAULT_BULK_PLATFORM_FEE_PERCENT = 30;

export type BulkCommissionType = 'percent' | 'flat';

export type BulkCommissionIntent = {
  type: BulkCommissionType;
  defaultRate: number;
  currency?: string;
  maxRate?: number;
};

export type BulkCommissionBuild =
  | {
      ok: true;
      type: 'percent';
      /** Only the default partner rate — never max_rate (admin "load partner rate"). */
      commissions: Array<{ Commission: string }>;
      commission_store: number;
      fee_percent: number;
      /** Preview/metadata only; not written into Offer.commissions. */
      max_rate?: number;
      note?: undefined;
    }
  | {
      ok: true;
      type: 'flat';
      commissions: Array<{ Commission: string }>;
      /** Flat rows leave commission_store untouched on write. */
      commission_store: undefined;
      fee_percent: number;
      max_rate?: number;
      note: 'flat – manual';
    }
  | { ok: false; reason: string };

/** Why a flat row is refused: it needs a 3-letter currency (#5176). */
const FLAT_CURRENCY_REASON = 'flat_currency_must_be_3_letter_code';

function isCurrencyCode(value: string | undefined): value is string {
  return value !== undefined && /^[A-Z]{3}$/.test(value);
}

/** Fee % → net factor. Non-finite / out-of-range fees fall back to 30%. */
function netFactorForBulkFee(feePercent: number): number {
  const fee =
    Number.isFinite(feePercent) && feePercent >= 0 && feePercent < 100
      ? feePercent
      : DEFAULT_BULK_PLATFORM_FEE_PERCENT;
  return 1 - fee / 100;
}

/** raw partner % → user-facing commission_store. */
export function applyBulkPlatformFee(raw: number, feePercent: number): number {
  return cutMoney2(raw * netFactorForBulkFee(feePercent));
}

/**
 * Resolve FeeRate.system with the same 30% fallback the admin offer form uses
 * when get-fee-rate is missing / unloaded.
 */
export function resolveBulkFeePercent(
  systemFee: number | null | undefined,
): number {
  if (
    typeof systemFee === 'number' &&
    Number.isFinite(systemFee) &&
    systemFee >= 0 &&
    systemFee < 100
  ) {
    return systemFee;
  }
  return DEFAULT_BULK_PLATFORM_FEE_PERCENT;
}

/**
 * Parse optional CSV commission fields. Blank / zero default_rate → no intent
 * (caller leaves offer commission unchanged).
 */
export function parseBulkCommissionIntent(input: {
  commission_type?: string | null;
  default_rate?: number | null;
  currency?: string | null;
  max_rate?: number | null;
}):
  | { ok: true; intent: null }
  | { ok: true; intent: BulkCommissionIntent }
  | { ok: false; reason: string } {
  const typeRaw = (input.commission_type ?? '').trim().toLowerCase();
  const rate = input.default_rate;
  const hasRate =
    rate != null && typeof rate === 'number' && Number.isFinite(rate);
  const rateValue = hasRate ? Number(rate) : undefined;

  // Zero / blank rate → no commission change, even if type is present.
  if (rateValue === undefined || rateValue === 0) {
    if (!typeRaw && input.max_rate == null && !(input.currency ?? '').trim()) {
      return { ok: true, intent: null };
    }
    if (rateValue === 0 || rateValue === undefined) {
      return { ok: true, intent: null };
    }
  }

  if (!typeRaw) {
    return {
      ok: false,
      reason: 'commission_type_required_when_default_rate_set',
    };
  }
  if (typeRaw !== 'percent' && typeRaw !== 'flat') {
    return { ok: false, reason: 'commission_type_must_be_percent_or_flat' };
  }

  if (rateValue! < 0) {
    return { ok: false, reason: 'default_rate_must_be_non_negative' };
  }

  if (typeRaw === 'percent') {
    if (rateValue! > 100) {
      return { ok: false, reason: 'percent_default_rate_must_be_0_to_100' };
    }
    const maxRaw = input.max_rate;
    if (
      maxRaw != null &&
      typeof maxRaw === 'number' &&
      Number.isFinite(maxRaw)
    ) {
      if (maxRaw < 0 || maxRaw > 100) {
        return { ok: false, reason: 'percent_max_rate_must_be_0_to_100' };
      }
    }
  }

  const currency = (input.currency ?? '').trim().toUpperCase() || undefined;
  // #5176: a flat amount is stored as `CCC n.nn`, the only amount form the
  // member-rate rule reads. Without a currency it would be stored as a bare
  // number, which the rule reads as a percent partner rate.
  if (typeRaw === 'flat' && !isCurrencyCode(currency)) {
    return { ok: false, reason: FLAT_CURRENCY_REASON };
  }
  const maxRate =
    input.max_rate != null &&
    typeof input.max_rate === 'number' &&
    Number.isFinite(input.max_rate) &&
    input.max_rate > 0
      ? Number(input.max_rate)
      : undefined;

  return {
    ok: true,
    intent: {
      type: typeRaw,
      defaultRate: rateValue!,
      ...(currency ? { currency } : {}),
      ...(maxRate !== undefined ? { maxRate } : {}),
    },
  };
}

/** Build Offer.commissions (+ commission_store for percent) from a validated intent. */
export function buildBulkCommissionPatch(
  intent: BulkCommissionIntent,
  feePercent: number,
): BulkCommissionBuild {
  const fee = resolveBulkFeePercent(feePercent);
  const maxMeta =
    intent.maxRate != null && intent.maxRate > 0
      ? { max_rate: cutMoney2(intent.maxRate) }
      : {};
  if (intent.type === 'percent') {
    // #5126: the member rate comes from the partner rate as stored (cut), so
    // it is never above the member-rate rule's limit for that stored rate.
    const partner = cutMoney2(intent.defaultRate);
    return {
      ok: true,
      type: 'percent',
      commissions: [{ Commission: `${partner}%` }],
      commission_store: applyBulkPlatformFee(partner, fee),
      fee_percent: fee,
      ...maxMeta,
    };
  }

  // #5176: `USD 9.10`, the form the member-rate rule reads as an amount (and
  // the form the Impact catalogue refresh writes). Never a bare number.
  const currency = intent.currency?.trim().toUpperCase();
  if (!isCurrencyCode(currency)) {
    return { ok: false, reason: FLAT_CURRENCY_REASON };
  }
  const amount = cutMoney2(intent.defaultRate);
  return {
    ok: true,
    type: 'flat',
    commissions: [{ Commission: `${currency} ${amount.toFixed(2)}` }],
    commission_store: undefined,
    fee_percent: fee,
    note: 'flat – manual',
    ...maxMeta,
  };
}
