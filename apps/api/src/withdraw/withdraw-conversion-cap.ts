// prod-readiness F7: single source of truth for a non-quest conversion's
// withdrawable net. The customer transaction display (listCheckWithdrawNew ->
// payoutNew) subtracts the system fee FIRST, then caps at the PER-OFFER
// max_cap (offer.max_cap ?? global fee.max_cap). The withdrawal balance GATE
// (checkWithdraw) previously capped at the flat GLOBAL fee.max_cap BEFORE the
// fee, so for any offer whose max_cap is below the global cap the gate
// over-credited the balance relative to what the display shows — letting a user
// withdraw more than they earned under the per-offer ceiling.
//
// This helper makes both paths compute the same value:
//   net = cutMoney2(min(payout - payout * feeSystemPercent/100, maxCap))
// where maxCap is the per-offer cap (offer.max_cap ?? fee.max_cap).
//
// #998: Max cap only applies on/after customer-app disclosure
// (DEFAULT_MAX_CAP_ENFORCE_FROM / MAX_CAP_ENFORCE_FROM). Pre-cutoff conversions
// use fee-only (FeeRate.system % to GoGoCash; user keeps the rest) — no Max cap.
//
// #3106: cut to 2 decimals (never round). Prefer purchase-time
// `terms_fee_percent` / `terms_max_cap` when present so Fee Structure edits
// cannot re-price old orders.
//
// Quest rewards (`reward_conversion_quest`) are uncapped and fee-exempt and are
// handled by the caller, not here.

import { cutMoney2 } from './cut-money';

/** #955 / PR #960 merge — Max cap first shown on customer shop detail. */
export const DEFAULT_MAX_CAP_ENFORCE_FROM = new Date(
  '2026-07-26T16:02:40.000Z',
);

export function resolveMaxCapEnforceFrom(envValue?: string | null): Date {
  const raw = typeof envValue === 'string' ? envValue.trim() : '';
  if (!raw) {
    return new Date(DEFAULT_MAX_CAP_ENFORCE_FROM.getTime());
  }
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) {
    // Invalid override must not silently disable Max cap forever or shift the
    // gate — fall back to the disclosure default.
    console.warn(
      `[max-cap] MAX_CAP_ENFORCE_FROM=${JSON.stringify(raw)} is not a valid ISO date; using default ${DEFAULT_MAX_CAP_ENFORCE_FROM.toISOString()}`,
    );
    return new Date(DEFAULT_MAX_CAP_ENFORCE_FROM.getTime());
  }
  return parsed;
}

export function effectiveMaxCap(args: {
  datetimeConversion: Date | string | number | null | undefined;
  cutoff: Date;
  offerMaxCap?: number | null;
  feeMaxCap: number;
}): number {
  const when =
    args.datetimeConversion instanceof Date
      ? args.datetimeConversion
      : args.datetimeConversion == null || args.datetimeConversion === ''
        ? null
        : new Date(args.datetimeConversion);
  const whenMs = when ? when.getTime() : Number.NaN;
  // Missing/invalid purchase time → grandfather (fee only). Matches legacy rows
  // that never disclosed Max cap on the customer app.
  if (!Number.isFinite(whenMs) || whenMs < args.cutoff.getTime()) {
    return Number.POSITIVE_INFINITY;
  }
  // #2837: only a positive cap is a cap. 0, a negative number or no value
  // means the Max cap switch is Off, and the global safety limit applies.
  const offerCap = args.offerMaxCap;
  if (
    typeof offerCap === 'number' &&
    Number.isFinite(offerCap) &&
    offerCap > 0
  ) {
    return offerCap;
  }
  return args.feeMaxCap;
}

export function cappedConversionNet(
  payout: number,
  feeSystemPercent: number,
  maxCap: number,
): number {
  const safePayout = Number.isFinite(payout) ? payout : 0;
  const feePct = Number.isFinite(feeSystemPercent) ? feeSystemPercent : 0;
  const payoutAfterFee = safePayout - (safePayout * feePct) / 100;
  // Infinity (pre-cutoff / uncapped) is not finite → leave at payoutAfterFee.
  const cap = Number.isFinite(maxCap) ? maxCap : payoutAfterFee;
  // #3106: cut per order line; balances sum already-cut lines.
  return cutMoney2(Math.min(payoutAfterFee, cap));
}

/**
 * #3106 — prefer purchase-time terms when the ingest stamp wrote them.
 * Legacy rows without `terms_fee_percent` keep the live FeeRate + effective
 * Max cap path.
 */
export function resolveConversionNetTerms(args: {
  liveFeeSystemPercent: number;
  liveMaxCap: number;
  termsFeePercent?: number | null;
  termsMaxCap?: number | null;
}): { feeSystemPercent: number; maxCap: number } {
  if (
    typeof args.termsFeePercent === 'number' &&
    Number.isFinite(args.termsFeePercent)
  ) {
    return {
      feeSystemPercent: args.termsFeePercent,
      maxCap:
        typeof args.termsMaxCap === 'number' &&
        Number.isFinite(args.termsMaxCap) &&
        args.termsMaxCap > 0
          ? args.termsMaxCap
          : Number.POSITIVE_INFINITY,
    };
  }
  return {
    feeSystemPercent: args.liveFeeSystemPercent,
    maxCap: args.liveMaxCap,
  };
}
