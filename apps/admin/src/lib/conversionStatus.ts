import { referralBonusLineTitle } from "./conversionType";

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
 * Exact match only — do not fold `paid` into `approved`, and do not
 * trim/lowercase. A release restores the status the row already stored.
 * Legacy `paid` is listed as itself (#3095, 12 Nov 2026): the partner paid
 * GGC, so the member gets paid; its release restores `paid`.
 */
export const RELEASABLE_QUARANTINE_ORIGINAL_STATUSES = [
  "approved",
  "paid",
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

/**
 * #3107 D3-B follow-up 2: the Status words for an order the partner reversed
 * after it was Confirmed, while its take-back line is open (the API marks it
 * `partner_reversal_open: true`; it stays approved and the line offsets its
 * cashback on the member's balance), and for the take-back line itself.
 */
const PARTNER_REVERSAL_OPEN_LABEL = "Taken back";

/** #3107 review r2 LOW 5: the Status words for a restore line. */
const PARTNER_REVERSAL_RESTORED_LABEL = "Restored";

/**
 * 18B: the Status words of an inviter's referral bonus take-back and
 * give-back line (founder, 1 Nov 2026, #4812). They are kept apart from the
 * partner's words above, so a change to one never moves the other, and the
 * line's full title stays on its description and offer.
 */
const REFERRAL_BONUS_TAKEN_BACK_STATUS = "Taken back";
const REFERRAL_BONUS_GIVEN_BACK_STATUS = "Given back";

/** The Status words and colour a row shows instead of its stored status. */
export type ConversionStatusOverride = {
  label: string;
  tone: "positive" | "pending" | "negative";
};

/**
 * #3107: the Status a row shows instead of its stored status, or null to show
 * the stored status as today. In order: a take-back line reads "Taken back"
 * and a restore line "Restored" (`row_kind: "partner_reversal"`); an order
 * with an open take-back reads "Taken back" (`partner_reversal_open`); an
 * order waiting for the partner's payment reads the waiting label
 * (`awaiting_partner_payment`). Only the API's marks are read; the admin never
 * re-derives a rule.
 *
 * 18B (#4812): an inviter's referral bonus take-back or give-back line
 * (`partner_reversal_subject: "referral_bonus"`) reads Taken back or Given
 * back in the same colours (founder, 1 Nov 2026, #4812); its full title stays on
 * the line's description and offer.
 */
export function conversionStatusOverride(
  row:
    | {
        row_kind?: unknown;
        partner_reversal_kind?: unknown;
        partner_reversal_subject?: unknown;
        partner_reversal_open?: unknown;
        awaiting_partner_payment?: unknown;
      }
    | null
    | undefined,
): ConversionStatusOverride | null {
  if (row?.row_kind === "partner_reversal") {
    if (referralBonusLineTitle(row) !== null) {
      return row.partner_reversal_kind === "take_back"
        ? { label: REFERRAL_BONUS_TAKEN_BACK_STATUS, tone: "negative" }
        : { label: REFERRAL_BONUS_GIVEN_BACK_STATUS, tone: "positive" };
    }
    if (row.partner_reversal_kind === "take_back") {
      return { label: PARTNER_REVERSAL_OPEN_LABEL, tone: "negative" };
    }
    if (row.partner_reversal_kind === "restore") {
      return { label: PARTNER_REVERSAL_RESTORED_LABEL, tone: "positive" };
    }
    return null;
  }
  if (row?.partner_reversal_open === true) {
    return { label: PARTNER_REVERSAL_OPEN_LABEL, tone: "negative" };
  }
  if (isAwaitingPartnerPayment(row)) {
    return { label: AWAITING_PARTNER_PAYMENT_LABEL, tone: "pending" };
  }
  return null;
}
