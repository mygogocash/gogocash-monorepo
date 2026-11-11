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
//
// #3106: a purchase stored with its brand terms (`terms_fee_percent`,
// `terms_max_cap`, written once at first ingest) is paid on those terms and
// cut to 2 decimals (`purchaseTermsNet`), so a later Fee Structure or Max cap
// edit cannot re-price it. A purchase without them keeps the formula above,
// uncut, so nothing already earned moves.

import mongoose from 'mongoose';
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

/**
 * #2837 / D1: a Max cap is a cap only above 0; 0 or below is Off, and the
 * global feerates.max_cap applies. A non-finite or non-number value is not a cap.
 */
export function isConfiguredMaxCap(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * #2837 / D1: what an Off cap (a Max cap at or below 0) pays: the global safety
 * limit when it is readable, else 0. Off never means unlimited, so a missing
 * limit fails closed. The MongoDB twins take the same value.
 */
export function offCapOf(globalMaxCap: number): number {
  return Number.isFinite(globalMaxCap) ? globalMaxCap : 0;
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
  // #2837 / D1: a shop cap of 0 or below is Off, so the global limit applies;
  // with no readable global limit it pays nothing. A missing shop cap keeps the
  // global limit as before.
  const offerCap = args.offerMaxCap;
  if (isConfiguredMaxCap(offerCap)) {
    return offerCap;
  }
  if (typeof offerCap === 'number' && Number.isFinite(offerCap)) {
    return offCapOf(args.feeMaxCap);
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
  const asDate = (field: string) =>
    mongoose.trusted({
      $convert: { input: field, to: 'date', onError: null, onNull: null },
    });
  return mongoose.trusted({
    $ifNull: [
      asDate('$datetime_conversion'),
      { $ifNull: [asDate('$createdAt'), '$$NOW'] },
    ],
  });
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

/**
 * #3106 — the brand terms saved on a purchase when it was first stored
 * (`stampPurchaseTermsSnapshot`): the Fee Structure % and the Max cap that
 * applied then. `maxCap` is Infinity when that purchase had no cap. A saved
 * cap of 0 or below is Off (#2837 / D1): `maxCap` is then the global limit.
 */
export type PurchaseTerms = { feeSystemPercent: number; maxCap: number };

/** The stored fields the terms (and the #3106 locked cashback) are read from. */
export type PurchaseTermsFields = {
  terms_fee_percent?: unknown;
  terms_max_cap?: unknown;
  /** #3106: the member cashback locked at Confirmed (`lockedCashbackOf`). */
  locked_cashback?: unknown;
};

/**
 * Projection for the fields `storedPurchaseTerms` and `lockedCashbackOf` read.
 */
export const PURCHASE_TERMS_NET_FIELDS = [
  'terms_fee_percent',
  'terms_max_cap',
  'locked_cashback',
] as const;

/**
 * Just the saved-terms fields of a stored row, to hand to another module;
 * undefined for a row stored before #3106, which carries neither.
 */
export function purchaseTermsFieldsOf(
  row: PurchaseTermsFields | null | undefined,
): PurchaseTermsFields | undefined {
  if (
    !row ||
    (row.terms_fee_percent === undefined && row.terms_max_cap === undefined)
  ) {
    return undefined;
  }
  return {
    terms_fee_percent: row.terms_fee_percent,
    terms_max_cap: row.terms_max_cap,
    // #3106: the locked cashback travels with the terms, so the referral
    // friend net pays what the wallet pays.
    ...(row.locked_cashback !== undefined
      ? { locked_cashback: row.locked_cashback }
      : {}),
  };
}

/**
 * The saved terms of a purchase, or null when it has none: a purchase stored
 * before #3106, or one whose snapshot was never written. Those keep the live
 * Fee Structure and Max cap and are never cut, exactly as before. A saved cap
 * above 0 is the cap; a saved cap at or below 0 is Off (#2837 / D1) and reads
 * as `feeMaxCap`, the global safety limit (0 when that limit is not readable);
 * no saved cap is uncapped.
 */
export function storedPurchaseTerms(
  row: PurchaseTermsFields | null | undefined,
  feeMaxCap: number,
): PurchaseTerms | null {
  const fee = row?.terms_fee_percent;
  if (typeof fee !== 'number' || !Number.isFinite(fee)) return null;
  const cap = row?.terms_max_cap;
  let maxCap = Number.POSITIVE_INFINITY;
  if (isConfiguredMaxCap(cap)) {
    maxCap = cap;
  } else if (typeof cap === 'number' && Number.isFinite(cap)) {
    maxCap = offCapOf(feeMaxCap);
  }
  return { feeSystemPercent: fee, maxCap };
}

/**
 * #2837 / D1: true when a purchase with saved terms carries a Max cap that is
 * Off (a finite number at or below 0), so its net needs the live global limit.
 */
export function storedTermsCapIsOff(
  row: PurchaseTermsFields | null | undefined,
): boolean {
  const fee = row?.terms_fee_percent;
  const cap = row?.terms_max_cap;
  return (
    typeof fee === 'number' &&
    Number.isFinite(fee) &&
    typeof cap === 'number' &&
    Number.isFinite(cap) &&
    cap <= 0
  );
}

/**
 * #3106 — what a purchase with saved terms pays the member: payout x (1 -
 * fee) -> Max cap -> cut to 2 decimals, per order line. Balances add these
 * lines and never cut the total again. The MongoDB twin is the terms branch of
 * `buildConversionPayoutStages`.
 */
export function purchaseTermsNet(payout: number, terms: PurchaseTerms): number {
  return cutMoney2(
    cappedConversionNet(payout, terms.feeSystemPercent, terms.maxCap),
  );
}
