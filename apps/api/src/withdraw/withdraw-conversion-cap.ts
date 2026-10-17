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
// SEC-9: "pre-cutoff" must be shown, not assumed — see effectiveMaxCap.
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

type StoredTime = Date | string | number | null | undefined;

/** Epoch ms of a stored time, or NaN when it is absent or unreadable. */
function readableTimeMs(value: StoredTime): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && value.trim() !== '') {
    return new Date(value).getTime();
  }
  if (typeof value === 'number') return new Date(value).getTime();
  return Number.NaN;
}

export function effectiveMaxCap(args: {
  datetimeConversion: StoredTime;
  /**
   * The row's `createdAt`: when we first stored it. Consulted only when the
   * purchase time is missing or unreadable (SEC-9).
   */
  firstStoredAt?: StoredTime;
  cutoff: Date;
  offerMaxCap?: number | null;
  feeMaxCap: number;
}): number {
  // SEC-9: a missing or unreadable purchase time used to grandfather the row,
  // so any row that could not prove it predated the disclosure escaped Max
  // cap. The exemption is for purchases made before the cap was shown: fall
  // back to when we first stored the row, which a provider cannot backdate,
  // and with neither readable, apply the cap. Legacy rows stored before the
  // cutoff keep their exemption.
  const purchasedMs = readableTimeMs(args.datetimeConversion);
  const whenMs = Number.isFinite(purchasedMs)
    ? purchasedMs
    : readableTimeMs(args.firstStoredAt);
  if (Number.isFinite(whenMs) && whenMs < args.cutoff.getTime()) {
    return Number.POSITIVE_INFINITY;
  }
  const offerCap = args.offerMaxCap;
  if (typeof offerCap === 'number' && Number.isFinite(offerCap)) {
    return offerCap;
  }
  return args.feeMaxCap;
}

/**
 * The Mongo twin of the time `effectiveMaxCap` judges, for the customer
 * display aggregation (listCheckWithdrawNew). Compare it with the cutoff using
 * `$lt`. The purchase time if readable as a date, else the row's `createdAt`,
 * else `$$NOW`, which is never before the cutoff, so the row is capped.
 * `$convert` reads a legacy string or epoch number the way `new Date()` does
 * in JS, and turns anything unreadable into null. Nested `$ifNull` keeps it
 * valid on MongoDB < 5.0. Agreement with the JS rule is pinned by
 * withdraw-conversion-cap.mongo.spec.ts.
 */
export function conversionCapTimeExpression(): Record<string, unknown> {
  const asDate = (field: string) => ({
    $convert: { input: field, to: 'date', onError: null, onNull: null },
  });
  return {
    $ifNull: [
      asDate('$datetime_conversion'),
      { $ifNull: [asDate('$createdAt'), '$$NOW'] },
    ],
  };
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
