/**
 * Shop orders watch (#3133 F2), redesigned from the leftover-pages review
 * canvas (board 1, approved 3 Dec 2026). The words are the classic page's
 * (components/conversion/ShopOrdersWatchPanel.tsx): only the look changes.
 */
import type {
  ShopOrdersWatchOutcome,
  ShopOrdersWatchShop,
  ShopOrdersWatchTapReadReason,
  ShopOrdersWatchVerdict,
} from "@/lib/api/shopOrdersWatchApi";

import type { StatusTone } from "../ui/statusTones";

/** Which judged shops the list shows. `attention` (the default) is flagged and near misses. */
export type ShopsShown = "attention" | "all";

export function shopsWord(count: number): string {
  return count === 1 ? "1 shop" : `${count} shops`;
}

/** What a run did, in one sentence: the classic page's words. */
export function outcomeText(run: {
  status: ShopOrdersWatchOutcome;
  flagged: number;
  tapReadReason: ShopOrdersWatchTapReadReason | null;
}): string {
  switch (run.status) {
    case "sent":
      return `Emailed: ${shopsWord(run.flagged)} flagged.`;
    case "dry_run":
      return `Dry run: ${shopsWord(run.flagged)} would have been emailed. Nothing was sent.`;
    case "skipped":
      return "Not emailed: today's email was already sent, or no recipient is set.";
    case "noop":
      return "No shop fell far enough to flag.";
    case "nothing_judged":
      return "No shop had enough taps and orders to judge. Check that taps are still recorded.";
    case "not_enough_history":
      return "Tap records do not reach back 23 days yet.";
    case "taps_unreadable":
      if (run.tapReadReason === "missing_index") {
        return "Tap records could not be read: the tap index is missing (run migrate:tracking-tap-indexes).";
      }
      if (run.tapReadReason === "timeout") {
        return "Tap records could not be read: the read ran out of time.";
      }
      return "Tap records could not be read.";
    case "failed":
      return "The run failed. The worker log has the reason.";
  }
}

/** A run that could not judge anything for a reason someone should look at. */
export function outcomeIsProblem(status: ShopOrdersWatchOutcome): boolean {
  return (
    status === "taps_unreadable" ||
    status === "failed" ||
    status === "nothing_judged"
  );
}

export function modeWords(mode: "dry-run" | "apply"): string {
  return mode === "apply" ? "On (emails)" : "Dry run";
}

const VERDICT_WORDS: Readonly<Record<ShopOrdersWatchVerdict, string>> = {
  flagged: "Flagged",
  near_miss: "Near miss",
  ok: "OK",
};

const VERDICT_TONES: Readonly<Record<ShopOrdersWatchVerdict, StatusTone>> = {
  flagged: "warning",
  near_miss: "neutral",
  ok: "positive",
};

export function verdictWords(verdict: ShopOrdersWatchVerdict): string {
  return VERDICT_WORDS[verdict];
}

export function verdictTone(verdict: ShopOrdersWatchVerdict): StatusTone {
  return VERDICT_TONES[verdict];
}

/**
 * The shops the list shows, in the order the API keeps them (flagged in email
 * order, then near misses, then the rest).
 */
export function shownShops(
  shops: readonly ShopOrdersWatchShop[],
  shown: ShopsShown,
): ShopOrdersWatchShop[] {
  if (shown === "all") return [...shops];
  return shops.filter((shop) => shop.verdict !== "ok");
}

/** `24-11-2026 to 30-11-2026` (the API's period) as `24/11/2026 to 30/11/2026`. */
export function periodWords(period: string): string {
  return period.replace(/\b(\d{2})-(\d{2})-(\d{4})\b/g, "$1/$2/$3");
}

/** The share of the expected orders that did not arrive, as a whole percent. */
export function dropWords(drop: number): string {
  return `${Math.round(drop * 100)}%`;
}

/** Standard deviations below expected, two decimals as the classic page shows them. */
export function scoreWords(z: number): string {
  return z.toFixed(2);
}

/** `83% → 63%`: orders per tap before, then in the last 7 days. */
export function rateWords(shop: ShopOrdersWatchShop): string {
  const before = shop.baselineRate || "—";
  const now = shop.recentRate || "—";
  return `${before} → ${now}`;
}

/** A shop's row key: one offer of one partner. */
export function shopKey(shop: ShopOrdersWatchShop): string {
  return `${shop.partner}:${shop.offerId}`;
}
