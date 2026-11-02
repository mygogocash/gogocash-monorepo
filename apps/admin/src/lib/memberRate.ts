import type { MemberRateCheck } from "@/lib/api";

/**
 * #3112 S4: the one server member-rate rule (owner decision, 2 Oct 2026):
 * a member rate is at most partner x 70% (1 - Fee Structure fee), cut to 2
 * decimals. A programme cannot go live without a member rate (the API answers
 * 409 MEMBER_RATE_MISSING), and a rate above the ceiling is flagged. It is
 * saved as typed unless the API refuses saves that raise one (#4939, 409
 * MEMBER_RATE_ABOVE_PARTNER, `refuses_above`). The admin never computes the
 * rule itself: it shows what `GET /admin/offer/:id/member-rate-check` and the
 * 409 say.
 */

/** Why Create Brand refuses a discovered campaign with no member rate. */
export const MEMBER_RATE_ATTACH_REASON =
  "This campaign has no member rate yet. Set its Cashback first (Ready for review → Open brand setup), then attach it.";

/** Shown on the brand page while the programme has no member rate. */
export const MEMBER_RATE_MISSING_NOTICE =
  "No member rate yet. This programme cannot go live until its Cashback is set.";

/**
 * One line per value above the ceiling, e.g. `commission_store 4.9% (at
 * most 2.94%)`. Values with nothing to compare with are left out: they are
 * not above the partner, only unchecked.
 */
export function memberRateAboveLines(check: MemberRateCheck): string[] {
  return check.findings
    .filter((finding) => finding.ceiling !== null)
    .map(
      (finding) =>
        `${memberRateFieldLabel(finding.field)} ${finding.member} (at most ${finding.ceiling})`,
    );
}

/** `commission_store` → "Cashback"; `product_type:Hotels` → "Hotels". */
export function memberRateFieldLabel(field: string): string {
  if (field === "commission_store") return "Cashback";
  return field.startsWith("product_type:")
    ? field.slice("product_type:".length)
    : field;
}

/** The headline of the above-partner warning, with the share in force. */
export function memberRateAboveHeadline(check: MemberRateCheck): string {
  const share = check.member_share_percent;
  // #4939: while the API refuses saves above the ceiling, say so.
  const refused = check.refuses_above === true;
  if (check.status === "fixed_amount_shown_as_percent") {
    const headline = `Member rate is above partner × ${share}%. The partner pays fixed amounts: an amount may have been typed as a percent.`;
    return refused ? `${headline} New saves above it are refused.` : headline;
  }
  return refused
    ? `Member rate is above partner × ${share}%, cut to 2 decimals. New saves above it are refused.`
    : `Member rate is above partner × ${share}%, cut to 2 decimals. It is saved as entered and flagged in the activity log.`;
}
