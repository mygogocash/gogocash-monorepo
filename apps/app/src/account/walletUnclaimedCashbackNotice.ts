/**
 * #1732 — tell an unlinked member WHY their wallet reads all zeros.
 *
 * Two independent mechanisms hide MyCashback money from a member whose
 * MyCashback account carries no `mycashback_linked_ids` entry, and both are
 * deliberate (#810):
 *
 *  - the MyCashback row itself is filtered out of the summary, because a 0.00
 *    row for a product the member never signed up for is noise; and
 *  - their MyCashback-attributed conversions carry `aff_sub1: "tmn.<buyerId>"`,
 *    which matches neither branch of the server's conversion scope filter
 *    (`user_id` / `aff_sub1: "user_id:<hex24>"`), so Pending, Total Accumulated
 *    and Withdrawn all resolve to 0 as well.
 *
 * The result is a screen that cannot distinguish "you have earned nothing" from
 * "your balance is not reachable from this account" — the member reads it as
 * lost cashback. This predicate decides when to say which.
 *
 * DELIBERATELY NOT a balance claim. It never asserts that money exists, and it
 * is never derived from matching the member's phone or email against a
 * MyCashback account: that inference is the recycled-Thai-mobile heuristic #810
 * deleted, and using it for DISPLAY would disclose one member's balance to
 * whoever later received their number. The notice explains a reachability rule
 * that is true for every unlinked member and points at support, who can
 * adjudicate ownership properly.
 */
export function shouldShowUnlinkedCashbackNotice(args: {
  metrics: ReadonlyArray<{ amountTHB?: number }>;
  myCashbackLinked: boolean;
  summaryBlocking: boolean;
}): boolean {
  // An in-flight summary is all zeros. Showing the notice here would tell every
  // member their balance is unreachable and then retract it on load.
  if (args.summaryBlocking) {
    return false;
  }

  // A linked member already sees their MyCashback row; nothing to explain.
  if (args.myCashbackLinked) {
    return false;
  }

  // Any visible money means the wallet is not the alarming empty screen this
  // notice exists for, so earning members get no extra chrome.
  return !args.metrics.some((metric) => hasVisibleBalance(metric.amountTHB));
}

/**
 * Only a finite positive amount counts as money the member can see. Fixture
 * rows omit `amountTHB` entirely, and a NaN would otherwise pass a naive
 * `> 0`-negation and silently suppress the explanation.
 */
function hasVisibleBalance(amountTHB: number | undefined): boolean {
  return typeof amountTHB === "number" && Number.isFinite(amountTHB) && amountTHB > 0;
}
