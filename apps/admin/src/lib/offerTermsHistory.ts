import { cutMoney2 } from "@gogocash/contracts";

import { formatPercentAmount } from "@/lib/commissionFee";
import { formatMaxCap } from "@/lib/offerMaxCap";
import type { OfferTerms, OfferTermsHistoryEntry } from "@/types/api";

/**
 * #3106: how the brand page reads one terms version. Money and rates are cut
 * to 2 decimals, never rounded (owner rule, 2 Oct 2026), through the admin's
 * cutting formatters, not the redesign's rounding `formatMoney`.
 */

/** #3129: a member rate is set only above 0; 0, below 0 or none reads Not set. */
function memberRateText(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? `${formatPercentAmount(value)}%`
    : "Not set";
}

/**
 * #5438: a Max cap in the currency its version carries for that side. The
 * server fills a side saved before the currency was recorded from the
 * nearest newer version (review round 3, M1); a side still without one
 * prints the amount, cut to 2 decimals, with no code: never a guessed one,
 * such as the program's currency now.
 */
function capText(
  value: number | null,
  capCurrency: OfferTerms["cap_currency"],
): string {
  if (capCurrency) return formatMaxCap(value, capCurrency);
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? cutMoney2(value).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    : "Off";
}

/**
 * One line per term whose shown value the version changed: "Max cap: Off →
 * 10.00 THB". A term whose before and after read the same is left out. Both
 * admin brand saves store 0 for a Max cap or member rate never set, so the
 * first save of any section records none → 0, which reads "Off" or "Not set"
 * on both sides.
 */
export function offerTermsChangeLines(entry: OfferTermsHistoryEntry): string[] {
  const lines: string[] = [];
  const capBefore = capText(entry.before.max_cap, entry.before.cap_currency);
  const capAfter = capText(entry.after.max_cap, entry.after.cap_currency);
  if (capBefore !== capAfter) {
    lines.push(`Max cap: ${capBefore} → ${capAfter}`);
  }
  const rateBefore = memberRateText(entry.before.member_rate);
  const rateAfter = memberRateText(entry.after.member_rate);
  if (rateBefore !== rateAfter) {
    lines.push(`Member rate: ${rateBefore} → ${rateAfter}`);
  }
  return lines;
}

/**
 * The versions a card lists, in the order read (newest first), each with its
 * lines. A version with no line left (every term it moved reads the same
 * before and after) is not listed.
 */
export function offerTermsVersionsShown(
  versions: readonly OfferTermsHistoryEntry[],
): { version: OfferTermsHistoryEntry; lines: string[] }[] {
  return versions
    .map((version) => ({
      version,
      lines: offerTermsChangeLines(version),
    }))
    .filter((shown) => shown.lines.length > 0);
}

/**
 * #5438, review round 4, Low 1: the line under a card whose list prints a
 * Max cap amount with no code, so the admin knows why.
 */
export const OFFER_TERMS_UNRECORDED_CURRENCY_NOTE =
  "Amounts with no currency were saved before the currency was recorded.";

function isCapAmount(value: number | null): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Whether a listed Max cap line prints an amount with no recorded currency.
 * Off prints no amount, so an Off side never counts.
 */
export function offerTermsShowsUnrecordedCurrency(
  shown: readonly { version: OfferTermsHistoryEntry; lines: string[] }[],
): boolean {
  return shown.some(
    ({ version, lines }) =>
      lines.some((line) => line.startsWith("Max cap: ")) &&
      [version.before, version.after].some(
        (side) => !side.cap_currency && isCapAmount(side.max_cap),
      ),
  );
}

/** Who saved the version. */
export function offerTermsSavedBy(entry: OfferTermsHistoryEntry): string {
  const who = entry.actor.label || entry.actor.id;
  return who ? `By ${who}` : "Who saved it was not recorded";
}

/** Every history query of one offer, whatever Max cap and member rate its key carries. */
export function offerTermsHistoryKey(offerId: string) {
  return ["admin", "offer-terms-history", offerId] as const;
}

/**
 * The history's query key for one offer. The key carries the offer's stored
 * Max cap and member rate. A save invalidates `offerTermsHistoryKey`, and the
 * cards read the history with `staleTime: 0`, so a key switch back to an
 * earlier value reads the history again instead of trusting a list cached
 * before the latest version. Until that read returns, the card shows the
 * cached list.
 */
export function offerTermsHistoryQueryKey(
  offerId: string,
  maxCap: number | null | undefined,
  memberRate: number | null | undefined,
) {
  return [
    ...offerTermsHistoryKey(offerId),
    maxCap ?? null,
    memberRate ?? null,
  ] as const;
}
