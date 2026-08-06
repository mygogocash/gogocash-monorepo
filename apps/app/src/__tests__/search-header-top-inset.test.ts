import { describe, expect, it } from "vitest";

import { resolveSearchHeaderTopPadding } from "@mobile/screens/search/searchHeaderTopPadding";
import { spacing } from "@mobile/theme/tokens";

/**
 * Reported on a real iPhone 16 Pro 2026-08-06: the search bar sat hard against the
 * bottom edge of the Dynamic Island.
 *
 * The header read `paddingTop: Math.max(topInset, 8)`, which treats the safe-area
 * inset and the design gap as ALTERNATIVES. At a 59pt inset that returns 59 — the
 * inset exactly — so the bar began at the first pixel of usable screen with no
 * breathing room at all. On web the inset is 0, so it returned 8 and looked
 * correct, which is why this only ever showed up on device.
 *
 * They have to be ADDED. That is what every other screen in the app already does,
 * e.g. CustomerAccountSetupScreen's `Math.max(spacing.md, insets.top + spacing.md)`.
 */
describe("search header top padding", () => {
  it("web > given no inset > then the design gap alone", () => {
    expect(resolveSearchHeaderTopPadding(0)).toBe(spacing.md);
  });

  /** The bug: the old formula returned the inset itself, leaving a zero gap. */
  it.each([
    ["Android status bar", 20],
    ["iPhone with a notch", 47],
    ["iPhone 16 Pro Dynamic Island", 59],
    ["a very tall future inset", 96],
  ])("device > given %s (%ipt) > then the gap sits BELOW the inset", (_label, inset) => {
    const padding = resolveSearchHeaderTopPadding(inset);

    expect(padding).toBe(inset + spacing.md);
    // The property that actually failed before: clear space below the island.
    expect(padding - inset).toBe(spacing.md);
    expect(padding).toBeGreaterThan(inset);
  });

  it("regression > given the 16 Pro inset > then it is not the old max() result", () => {
    // Math.max(59, 8) === 59 — the exact value that put the bar under the island.
    expect(resolveSearchHeaderTopPadding(59)).not.toBe(59);
  });

  it("guard > given a nonsense inset > then it falls back to the gap, never negative", () => {
    for (const bad of [-40, Number.NaN, Number.POSITIVE_INFINITY]) {
      const padding = resolveSearchHeaderTopPadding(bad);
      expect(Number.isFinite(padding), String(bad)).toBe(true);
      expect(padding).toBeGreaterThanOrEqual(spacing.md);
    }
  });

  it("monotonic > given a taller inset > then the padding never shrinks", () => {
    const insets = [0, 20, 47, 59, 96];
    const paddings = insets.map(resolveSearchHeaderTopPadding);
    expect(paddings).toEqual([...paddings].sort((a, b) => a - b));
  });
});
