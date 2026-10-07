/**
 * Member-facing rejection reason types for affiliate conversions (#3131 / D4).
 *
 * Stored on every rejected order so members see a typed, localised
 * "<Brand> notice: <reason>" line and the team can count reasons. The partner's
 * original note stays on `affiliate_remarks`; this field is our classification.
 *
 * `apps/api/src/common/conversion-rejection-reason.ts` is the API runtime copy
 * (SWC cannot load this package). Keep the two lists byte-identical — the
 * contract-parity spec turns drift into a red build.
 */

export const CONVERSION_REJECTION_REASON_TYPES = [
  "cancelled_or_returned",
  "another_link",
  "item_no_earn",
  "shop_cant_find",
  "repeat",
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
