import { formatPercentAmount } from "@/lib/commissionFee";
import { formatMoney } from "@/lib/currencyFormat";
import type { OfferTermsHistoryEntry } from "@/types/api";

/**
 * #3106: how the brand page reads one terms version. Money and rates are cut
 * to 2 decimals, never rounded (owner rule, 2 Oct 2026), through the admin's
 * cutting formatters, not the redesign's rounding `formatMoney`.
 */

/** #2837: a Max cap above 0 is On; 0, below 0 or none is Off. */
function maxCapText(value: number | null, currency: string): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? formatMoney(value, currency, { decimals: 2 })
    : "Off";
}

/** #3129: a member rate is set only above 0; 0, below 0 or none reads Not set. */
function memberRateText(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? `${formatPercentAmount(value)}%`
    : "Not set";
}

/**
 * One line per term whose shown value the version changed: "Max cap: Off →
 * 10.00 THB". A term whose before and after read the same is left out. Both
 * admin brand saves store 0 for a Max cap or member rate never set, so the
 * first save of any section records none → 0, which reads "Off" or "Not set"
 * on both sides.
 */
export function offerTermsChangeLines(
  entry: OfferTermsHistoryEntry,
  currency: string,
): string[] {
  const lines: string[] = [];
  const capBefore = maxCapText(entry.before.max_cap, currency);
  const capAfter = maxCapText(entry.after.max_cap, currency);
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
  currency: string,
): { version: OfferTermsHistoryEntry; lines: string[] }[] {
  return versions
    .map((version) => ({
      version,
      lines: offerTermsChangeLines(version, currency),
    }))
    .filter((shown) => shown.lines.length > 0);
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
