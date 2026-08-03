/**
 * How far back a missing-order claim can reach.
 *
 * #1433 — the purchase-date picker opened on 1 Jan BE 2543 (~26 years ago) and
 * nothing stopped a claim being filed for it. The Buddhist-era calendar was not
 * the cause: 1 Jan 2000 CE *is* 1 Jan 2543 BE, so the Thai locale was rendering
 * a Gregorian default faithfully. The default came from the shared
 * `BirthDateField` (`DEFAULT_DOB = 2000-01-01`), which Missing Orders reuses
 * verbatim — a reasonable starting point for a date of birth, and a terrible
 * one for a purchase the member made a fortnight ago.
 *
 * The number lives here rather than inline so the picker's floor and the
 * claim's validity are the same value. A client-only cap would be cosmetic:
 * the API accepts whatever it is sent, so the same window is enforced in
 * `offer.service.ts` on submission.
 *
 * 90 days is the practical ceiling for partner-network investigation — beyond
 * it the conversion data the claim would be checked against no longer exists,
 * so accepting the claim only promises the member an answer nobody can give.
 */
export const MISSING_ORDER_CLAIM_MAX_AGE_DAYS = 90;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The oldest purchase date a member may still claim for, relative to `now`. */
export function earliestClaimablePurchaseDate(now: Date = new Date()): Date {
  return new Date(now.getTime() - MISSING_ORDER_CLAIM_MAX_AGE_DAYS * MS_PER_DAY);
}

/**
 * Whether `purchaseDate` falls inside the claim window.
 *
 * Refuses future dates as well as stale ones: the picker already caps at today,
 * and a predicate that disagreed with it would accept through the API exactly
 * what the UI refuses to offer. An unparseable date is refused rather than
 * treated as open — a claim whose date we cannot read is not one we can check.
 */
export function isClaimablePurchaseDate(
  purchaseDate: Date,
  now: Date = new Date(),
): boolean {
  const time = purchaseDate.getTime();
  if (Number.isNaN(time)) {
    return false;
  }
  return time <= now.getTime() && time >= earliestClaimablePurchaseDate(now).getTime();
}
