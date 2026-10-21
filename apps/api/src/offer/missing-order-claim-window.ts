/**
 * #3115 — the missing-order claim window, owner decision of 2 Oct 2026.
 *
 * The window is the partner's own limit for a missing-conversion claim,
 * counted from the purchase date. Involve Asia accepts a claim up to 90 days
 * after the purchase, and the team sends each claim by hand, so in-app filing
 * closes a few days before that limit (day 85). A claim filed on the last day
 * the app allows still leaves the team five days to send it.
 *
 * Only Involve's limit is on record. Every partner uses it until the owner
 * records another partner's own limit; then this becomes a per-partner table.
 *
 * The app mirrors these numbers in apps/app/src/lib/missingOrdersClaimWindow.ts.
 * apps/api does not depend on apps/app, so both sides are pinned by tests and
 * the picker's floor and the server's refusal cannot drift apart.
 */

/** Days after the purchase that the partner still accepts a claim. */
export const MISSING_ORDER_PARTNER_DEADLINE_DAYS = 90;

/** Days after the purchase that a member may still file a claim in the app. */
export const MISSING_ORDER_CLAIM_MAX_AGE_DAYS = 85;

/**
 * The daily ops report lists claims still at New whose partner deadline is
 * this many days away or fewer.
 */
export const MISSING_ORDER_DEADLINE_ALERT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The last moment the partner accepts a claim for this purchase. */
export function missingOrderPartnerDeadline(purchaseDate: Date): Date {
  return new Date(
    purchaseDate.getTime() + MISSING_ORDER_PARTNER_DEADLINE_DAYS * DAY_MS,
  );
}

/**
 * Purchase dates whose partner deadline falls in `[now, now + alertDays)`:
 * claims the team must send to the partner within the alert window.
 */
export function missingOrderDeadlineAlertPurchaseRange(now: Date): {
  from: Date;
  to: Date;
} {
  const deadlineOffset = MISSING_ORDER_PARTNER_DEADLINE_DAYS * DAY_MS;
  return {
    from: new Date(now.getTime() - deadlineOffset),
    to: new Date(
      now.getTime() -
        deadlineOffset +
        MISSING_ORDER_DEADLINE_ALERT_DAYS * DAY_MS,
    ),
  };
}
