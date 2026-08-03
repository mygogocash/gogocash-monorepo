import type { WalletMetricId } from "@mobile/api/walletMapper";

/**
 * Wallet summary card identity, keyed by `metricId` rather than display label.
 *
 * WHY THIS EXISTS: #1347 re-sectioned the summary into six rows and renamed the
 * labels — "Total Accumulated" became "Total earned cashback", and
 * "Withdrawable — MyCashback" became "MyCashback". Three branches in
 * WalletMetricCard still discriminated on the OLD label strings, so they went
 * quietly dead at the rename:
 *
 *   - the `wallet-metric-mycashback` testID stopped being emitted entirely,
 *     which is what left `e2e/wallet-layout.spec.ts` red;
 *   - the lifetime and MyCashback cards lost their icons and fell through to
 *     the generic banknote.
 *
 * Nothing failed loudly because a renamed label still renders fine — it just
 * stops matching. #1347 introduced `metricId` for exactly this reason on the
 * amount wiring ("rows are keyed now, so order is presentation only"); the same
 * argument applies to everything else the card derives. Labels are display
 * copy and translated at render, so they were never a safe discriminant.
 */

/** Locale-invariant e2e/Maestro anchors for the two withdrawable cards. */
export const WALLET_METRIC_TEST_IDS = {
  gogocashWithdrawable: "wallet-metric-gogocash",
  myCashback: "wallet-metric-mycashback",
} as const satisfies Partial<Record<WalletMetricId, string>>;

/**
 * Test anchor for a summary card, or undefined for rows that need none.
 *
 * Only the withdrawable pair carries one: they are the cards the responsive
 * layout spec measures against each other, and the ones the Withdraw CTA
 * hangs off.
 */
export function resolveWalletMetricTestID(
  metricId: WalletMetricId | undefined,
): string | undefined {
  if (!metricId) return undefined;
  return (WALLET_METRIC_TEST_IDS as Partial<Record<WalletMetricId, string>>)[
    metricId
  ];
}

/**
 * Money that has not landed yet — withdrawable balances and cashback still
 * clearing — reads with the hourglass.
 *
 * Restores the pre-#1347 grouping, whose comment named exactly this family
 * (both withdrawable rows plus pending). `rejected` and `totalWithdrawn` are
 * settled outcomes and keep the banknote.
 */
const HOURGLASS_METRICS = new Set<WalletMetricId>([
  "gogocashWithdrawable",
  "myCashback",
  "pending",
]);

export function walletMetricUsesHourglassIcon(
  metricId: WalletMetricId | undefined,
): boolean {
  return metricId !== undefined && HOURGLASS_METRICS.has(metricId);
}

/** The lifetime headline card, which reads with the wallet glyph. */
export function walletMetricUsesWalletIcon(
  metricId: WalletMetricId | undefined,
): boolean {
  return metricId === "totalEarned";
}

/**
 * The one card that offers a Withdraw CTA.
 *
 * MyCashback is deliberately excluded: it is withdrawn through the linked
 * account toggle on /withdraw, not straight from this card.
 */
export function isWithdrawableGoGoCashMetric(
  metricId: WalletMetricId | undefined,
): boolean {
  return metricId === "gogocashWithdrawable";
}
