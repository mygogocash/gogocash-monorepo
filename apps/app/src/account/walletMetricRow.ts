import { spacing } from "@mobile/theme/tokens";

/**
 * #1226 — the width one Cashback Summary card needs before its 18px/700 label
 * fits in the two lines it is capped at. "Withdrawable — GoGoCash" is the
 * longest of the four, and Thai runs longer still.
 */
export const WALLET_METRIC_MIN_CARD_WIDTH = 170;

/** Gap between cards in the side-by-side row (`walletMetricRow` uses spacing.sm). */
export const WALLET_METRIC_ROW_GAP = spacing.sm;

/**
 * Whether the side-by-side metric row would squeeze its cards under the width
 * floor, so the caller should fall back to the stacked layout.
 *
 * #1226 — the row used to be chosen by a VIEWPORT breakpoint (`!isDesktop`)
 * while the constraint that actually bites is the account shell's right pane:
 * at desktop the four cards each landed near 115px and React Native Web broke
 * the labels mid-word ("Withdrawa / ble — …"). Viewport-wide but
 * container-narrow was the worst pairing — widest type, least room. Pure so the
 * arithmetic is testable without mounting the screen.
 */
export function walletMetricRowIsCramped(
  containerWidth: number | null,
  metricCount: number,
): boolean {
  // No layout pass yet: assume the row fits rather than stacking and then
  // unstacking, which would flash on first paint.
  if (containerWidth === null || metricCount <= 1) {
    return false;
  }
  const required =
    metricCount * WALLET_METRIC_MIN_CARD_WIDTH +
    (metricCount - 1) * WALLET_METRIC_ROW_GAP;
  return containerWidth < required;
}
