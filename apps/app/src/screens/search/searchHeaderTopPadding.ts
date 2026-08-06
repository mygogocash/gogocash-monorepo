import { spacing } from "@mobile/theme/tokens";

/**
 * Top padding for the search header: the safe-area inset PLUS the design gap.
 *
 * This used to be `Math.max(topInset, 8)` inline in the header, which reads as a
 * sensible floor but is the wrong operation. `max` treats the inset and the gap as
 * alternatives, so on any device where the inset is the larger number it returns
 * the inset *exactly* — placing content at the first usable pixel with no clear
 * space at all. On an iPhone 16 Pro (59pt Dynamic Island) it returned 59 and the
 * search bar sat hard against the island. Web has a 0 inset, so it returned the
 * gap and looked correct, which is why it only ever surfaced on a real device.
 *
 * The inset is the region the OS has already taken; the gap is what the design
 * wants below it. Those are additive, and every other screen in the app already
 * does it that way — e.g. CustomerAccountSetupScreen's
 * `Math.max(spacing.md, insets.top + spacing.md)`.
 *
 * Non-finite or negative insets fall back to the gap alone: react-native-safe-area
 * -context can report 0 before the first layout pass, and a NaN reaching a padding
 * value silently collapses the whole row.
 */
export function resolveSearchHeaderTopPadding(topInset: number): number {
  if (!Number.isFinite(topInset) || topInset <= 0) {
    return spacing.md;
  }

  return topInset + spacing.md;
}
