/**
 * Client-side mirror of the API's `canonicalConversionStatus`
 * (apps/api/src/common/conversion-status.ts).
 *
 * Affiliate networks report a settled commission as `paid`; GoGoCash stores one
 * canonical `approved`. Legacy rows written before the ingest fold may still
 * carry `paid`, and — because nothing constrained the field — mixed case or
 * surrounding whitespace too.
 *
 * Every admin surface that branches on conversion status must go through this,
 * or a settled row renders in the rejected colour, drops out of a total, or
 * fails to preselect in a dropdown. Trim BEFORE lowercasing, exactly as the API
 * does, so '  PAID  ' and 'Paid' resolve the same way.
 *
 * Note this deliberately does NOT default a missing status to anything: a read
 * must never invent a status. Absent stays absent ('').
 */
export function canonicalConversionStatus(value: unknown): string {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  return normalized === "paid" ? "approved" : normalized;
}

/** True when the row is settled — either stored spelling, any casing/padding. */
export function isApprovedConversionStatus(value: unknown): boolean {
  return canonicalConversionStatus(value) === "approved";
}

/**
 * Mirror of the API's `isReleasableOriginalConversionStatus`
 * (`apps/api/src/common/conversion-status.ts`). Admin must not import the API
 * package.
 *
 * Exact match only — do not fold `paid`, and do not trim/lowercase. A release
 * restores the status the row already stored; inventing `approved` from
 * `paid` (or from `Approved`) would move money the leftover policy refused.
 */
export const RELEASABLE_QUARANTINE_ORIGINAL_STATUSES = [
  "approved",
  "pending",
] as const;

export function isReleasableOriginalConversionStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (RELEASABLE_QUARANTINE_ORIGINAL_STATUSES as readonly string[]).includes(
      status,
    )
  );
}

/**
 * Mirror of the API's `RELEASABLE_QUARANTINE_REASONS`
 * (`apps/api/src/common/conversion-status.ts`): the quarantine reasons the
 * release endpoint accepts. A missing click record (`unmatched_attribution`),
 * plus the SEC-9 postback-trust holds — a postback dated before the member's
 * tracking link, and an Involve approval we had never seen. Other holds guard
 * different threats and never get a Release button.
 */
export const RELEASABLE_QUARANTINE_REASONS = [
  "unmatched_attribution",
  "predates_mint",
  "unconfirmed_first_approval",
] as const;

export function isReleasableQuarantineReason(reason: unknown): boolean {
  return (
    typeof reason === "string" &&
    (RELEASABLE_QUARANTINE_REASONS as readonly string[]).includes(reason)
  );
}

/**
 * #3107 follow-up 6: the Status text for an order the partner approved that
 * still waits for the partner's payment under paid-only withdrawals
 * (`PAID_ONLY_WITHDRAW_FROM`), so it is not withdrawable yet. The API decides
 * it with its Confirmed rule (`isConfirmedConversion`,
 * apps/api/src/common/confirmed-conversion.ts) and sends
 * `awaiting_partner_payment: true`; the admin never re-derives the rule.
 */
export const AWAITING_PARTNER_PAYMENT_LABEL =
  "Approved, waiting for partner payment";

/**
 * True only for the API's mark, the boolean `true`. Absent (the switch off,
 * or any other order), `false` or a string reads as not waiting.
 */
export function isAwaitingPartnerPayment(
  row: { awaiting_partner_payment?: unknown } | null | undefined,
): boolean {
  return row?.awaiting_partner_payment === true;
}
