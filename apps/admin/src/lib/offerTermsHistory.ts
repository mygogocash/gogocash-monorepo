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

function memberRateText(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${formatPercentAmount(value)}%`
    : "Not set";
}

/** One line per term the version moved: "Max cap: Off → 10.00 THB". */
export function offerTermsChangeLines(
  entry: OfferTermsHistoryEntry,
  currency: string,
): string[] {
  const lines: string[] = [];
  if (entry.before.max_cap !== entry.after.max_cap) {
    lines.push(
      `Max cap: ${maxCapText(entry.before.max_cap, currency)} → ${maxCapText(entry.after.max_cap, currency)}`,
    );
  }
  if (entry.before.member_rate !== entry.after.member_rate) {
    lines.push(
      `Member rate: ${memberRateText(entry.before.member_rate)} → ${memberRateText(entry.after.member_rate)}`,
    );
  }
  return lines;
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
 * earlier value never serves a list read before the latest version.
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
