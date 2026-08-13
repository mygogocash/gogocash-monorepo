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

/**
 * The phone layout of the wallet summary — founder call 2026-08-13.
 *
 * Two decisions live here, both keyed on `metricId` for the reason this module exists
 * (labels are display copy and get renamed):
 *
 * 1. `gogocashWithdrawable` is DROPPED. On a phone the hero card sits directly above
 *    this section and reads the same metric, larger, beside the Withdraw button — so
 *    the row was the third appearance of one number on one screen. This is phone-only:
 *    desktop renders no hero, and that row is where the Withdraw CTA hangs
 *    (`isWithdrawableGoGoCashMetric`), so the desktop list keeps it.
 *
 * 2. `myCashback` is LIFTED OUT of the grid to sit full-width beneath it. It is a
 *    second withdrawable balance that the hero does NOT include, so it is the one live
 *    figure left in the card; source order puts it between `rejected` and `totalEarned`,
 *    which would both break the two-by-two into an odd row and bury it among lifetime
 *    totals.
 *
 * Anything unrecognised keeps its place in the grid. A metric added later must appear
 * somewhere rather than vanish — a silently missing money figure is the one failure
 * this must not have.
 */
const PHONE_GRID_ORDER: readonly WalletMetricId[] = [
  "pending",
  "rejected",
  "totalEarned",
  "totalWithdrawn",
];

export function resolveWalletPhoneSummaryLayout<
  TMetric extends { metricId?: WalletMetricId },
>(metrics: readonly TMetric[]): { grid: TMetric[]; linked: TMetric | undefined } {
  const kept = metrics.filter(
    (metric) => !isWithdrawableGoGoCashMetric(metric.metricId),
  );

  return {
    grid: kept
      .filter((metric) => metric.metricId !== "myCashback")
      .sort((a, b) => {
        const rank = (metricId: WalletMetricId | undefined) => {
          const index = metricId ? PHONE_GRID_ORDER.indexOf(metricId) : -1;
          // Unnamed metrics sort after the four this layout knows, keeping their
          // relative order rather than being dropped.
          return index === -1 ? PHONE_GRID_ORDER.length : index;
        };
        return rank(a.metricId) - rank(b.metricId);
      }),
    linked: kept.find((metric) => metric.metricId === "myCashback"),
  };
}
