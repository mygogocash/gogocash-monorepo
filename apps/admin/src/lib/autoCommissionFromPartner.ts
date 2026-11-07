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
 * #5491 review: networks that write a percent only with its sign, as the
 * API's list (`PERCENT_SIGN_REQUIRED_SOURCES`, member-rate-rule.ts).
 * AccessTrade sends a fixed reward as a plain number, stored as sent
 * (`{ CPC: "100" }`, an amount per click), which read as 100% put Auto at 70
 * at a 30% fee. Impact's bulk import stored a flat amount with no currency
 * bare before #5176 (`{ Commission: "5" }`), which read as 5% put Auto at
 * 3.50 on a programme that pays a flat amount (review round 2).
 */
const PERCENT_SIGN_REQUIRED_SOURCES: ReadonlySet<string> = new Set([
  "accesstrade",
  "impact",
]);

/**
 * One partner value as a percent, read whole: `4.2857%`, `5`, or a range
 * such as `3-5%`, which reads as its top. A fixed amount (`THB 50`) and a
 * number inside other words (`Up to 12%`) are not a percent, and neither is
 * a value without `%` when the network writes a percent with its sign.
 */
function partnerValuePercent(
  value: unknown,
  signRequired: boolean,
): number | null {
  if (typeof value === "number") {
    return !signRequired && Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim().toUpperCase();
  if (!text || AMOUNT.test(text)) return null;
  if (signRequired && !text.includes("%")) return null;
  const percent = PERCENT_OR_RANGE.exec(text);
  if (percent && (text.includes("%") || !percent[2])) {
    const top = Math.max(Number(percent[1]), Number(percent[2] ?? percent[1]));
    return Number.isFinite(top) ? top : null;
  }
  return null;
}

/**
 * #5582: every partner value that reads as a percent, in the order the rows
 * hold them, each exactly as read. The API's limit reads the same values
 * (`partnerRates`). `source` is the program's network (`offer.source`).
 */
export function partnerPercentsFromCommissions(
  commissions: unknown[],
  source?: string | null,
): number[] {
  if (!Array.isArray(commissions)) return [];
  const signRequired =
    typeof source === "string" && PERCENT_SIGN_REQUIRED_SOURCES.has(source);
  const percents: number[] = [];
  for (const entry of commissions) {
    const values =
      entry && typeof entry === "object"
        ? Object.values(entry as Record<string, unknown>)
        : [entry];
    for (const value of values) {
      const percent = partnerValuePercent(value, signRequired);
      if (percent !== null) percents.push(percent);
    }
  }
  return percents;
}

/**
 * #5582: the partner percent the API's member-rate limit is taken from
 * (`partnerPercent`, member-rate-rule.ts): the highest percent among the
 * partner rows, exactly as read, never cut or rounded. Null when no value is
 * a percent, where the API has no limit. A partner whose top rate is 0% has
 * a limit of 0, as on the API.
 */
export function partnerTopPercent(
  commissions: unknown[],
  source?: string | null,
): number | null {
  let top: number | null = null;
  for (const percent of partnerPercentsFromCommissions(commissions, source)) {
    if (top === null || percent > top) top = percent;
  }
  return top;
}

/**
 * Best partner % from the partner rows on file (no live API): the highest
 * percent among them, exactly as read, never cut or rounded. 0 when no value
 * is a percent, as Get best rate answers (#5125). `source` is the program's
 * network (`offer.source`), which Get best rate reads the rows with too.
 */
export function bestPartnerRawFromCommissions(
  commissions: unknown[],
  source?: string | null,
): number {
  return partnerTopPercent(commissions, source) ?? 0;
}
