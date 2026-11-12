/**
 * Why a store turned an order down, as a type (#3131 / #3127 D4).
 *
 * The API stores one of these on every rejected order and returns it on the
 * member conversion lists as `rejection_reason_type`, so the app can say why
 * in the member's language and the team can count reasons. The partner's own
 * note stays on `affiliate_remarks` for the admin; this field is our
 * classification of it.
 *
 * `apps/api/src/common/conversion-rejection-reason.ts` is the API runtime
 * copy. Keep the two lists identical and in the same order: the API's
 * contract-parity spec turns drift into a red build. A client must treat a
 * value it does not know (a type added later) as `other`.
 */

export const CONVERSION_REJECTION_REASON_TYPES = [
  "cancelled_or_returned",
  "another_link",
  "item_no_earn",
  "shop_cant_find",
  "repeat",
  // The shop's own decision under its checks (partner fraud notes, #5455).
  // Member words never name the check (owner wording B, 12 Nov 2026).
  "shop_decided",
  "other",
] as const;

export type ConversionRejectionReasonType =
  (typeof CONVERSION_REJECTION_REASON_TYPES)[number];

export function isConversionRejectionReasonType(
  value: unknown,
): value is ConversionRejectionReasonType {
  return (
    typeof value === "string" &&
    (CONVERSION_REJECTION_REASON_TYPES as readonly string[]).includes(value)
  );
}
