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
//   net = min(payout - payout * feeSystemPercent/100, maxCap)
// where maxCap is the per-offer cap (offer.max_cap ?? fee.max_cap).
//
// #998: Max cap only applies on/after customer-app disclosure
// (DEFAULT_MAX_CAP_ENFORCE_FROM / MAX_CAP_ENFORCE_FROM). Pre-cutoff conversions
// use fee-only (FeeRate.system % to GoGoCash; user keeps the rest) — no Max cap.
//
// #2837: an offer Max cap of 0 or less means Off, so the global fee.max_cap
// applies. Save paths wrote 0 for "no cap", and the customer app shows 0 as no
// cap, so reading 0 as a real 0 THB ceiling paid those purchases nothing.
//
// Quest rewards (`reward_conversion_quest`) are uncapped and fee-exempt and are
// handled by the caller, not here.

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

export function isOfferMaxCapSet(cap: unknown): cap is number {
  return typeof cap === 'number' && Number.isFinite(cap) && cap > 0;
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
  if (isOfferMaxCapSet(args.offerMaxCap)) {
    return args.offerMaxCap;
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
  return Math.min(payoutAfterFee, cap);
}
