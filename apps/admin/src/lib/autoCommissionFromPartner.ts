import {
  applyPlatformFee,
  DEFAULT_PLATFORM_FEE_PERCENT,
} from "@/lib/commissionFee";

/**
 * Partner % → form fields for the Auto ("apply platform fee") mode.
 *
 * #5491: the member rate is the partner's exact rate x (1 - fee), cut to 2
 * decimals once and never rounded: the API's member-rate limit
 * (`memberCeiling`, apps/api/src/offer/member-rate-rule.ts) by the same
 * formula, so Auto lands on the limit exactly. The Raw % box keeps the exact
 * rate too (`4.2857`), so a later fee change that works the member rate out
 * again from the box (`reconcileCommissionOnFeeChange`) still cuts once.
 * Cutting the partner rate first cut twice and could land 0.01 under the
 * limit: 1.4286% at a 30% fee saved 0.99 against 1.00.
 */
export function commissionFieldsFromPartnerRaw(
  rawPercent: number,
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): {
  commissionRaw: string;
  commission_store: number;
} | null {
  if (!Number.isFinite(rawPercent) || rawPercent <= 0) return null;
  return {
    commissionRaw: String(rawPercent),
    commission_store: applyPlatformFee(rawPercent, feePercent),
  };
}

/*
 * #5491: a programme's partner rate, read from its partner rows the way the
 * API's member-rate limit reads them and Get best rate answers. This mirrors
 * `parsePartnerRate` and `partnerPercent` (apps/api/src/offer/member-rate-rule.ts)
 * line for line. Admin must not import the API package, so
 * `autoCommissionFromPartner.parity.test.ts` runs both copies over one corpus
 * and every x/7 rate, and turns any drift into a red build.
 */
const AMOUNT = /^([A-Z]{3})\s*([\d,]+(?:\.\d+)?)$/;
const PERCENT_OR_RANGE =
  /^(\d+(?:\.\d+)?)\s*%?(?:\s*[-–]\s*(\d+(?:\.\d+)?)\s*%?)?$/;

/**
 * One partner value as a percent, read whole: `4.2857%`, `5`, or a range
 * such as `3-5%`, which reads as its top. A fixed amount (`THB 50`) and a
 * number inside other words (`Up to 12%`) are not a percent.
 */
function partnerValuePercent(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim().toUpperCase();
  if (!text || AMOUNT.test(text)) return null;
  const percent = PERCENT_OR_RANGE.exec(text);
  if (percent && (text.includes("%") || !percent[2])) {
    const top = Math.max(Number(percent[1]), Number(percent[2] ?? percent[1]));
    return Number.isFinite(top) ? top : null;
  }
  return null;
}

/**
 * Best partner % from the partner rows on file (no live API): the highest
 * percent among them, exactly as read, never cut or rounded. 0 when no value
 * is a percent, as Get best rate answers (#5125).
 */
export function bestPartnerRawFromCommissions(commissions: unknown[]): number {
  if (!Array.isArray(commissions)) return 0;
  let top: number | null = null;
  for (const entry of commissions) {
    const values =
      entry && typeof entry === "object"
        ? Object.values(entry as Record<string, unknown>)
        : [entry];
    for (const value of values) {
      const percent = partnerValuePercent(value);
      if (percent !== null && (top === null || percent > top)) top = percent;
    }
  }
  return top ?? 0;
}
