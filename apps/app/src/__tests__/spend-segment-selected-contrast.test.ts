import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * The selected direction pill — All / Income / Expense — carries a WHITE label
 * (owner call 2026-09-11).
 *
 * It used to be the brand mint with near-black ink, and the label could not
 * simply be recoloured: white on that mint measures 2.08:1, and the palette
 * already records the same failure for the dark variant ("white was 1.80:1 and
 * failed AA at every size"). The fill had to move with the label.
 *
 * ONE TOKEN COULD NOT SERVE BOTH THEMES, which is the trap this file exists to
 * hold shut. `accent` is a deep green on light (#005D46) and a LIGHT mint on
 * dark (#5EEAD4) — the same token name, opposite jobs. Reaching for it in both
 * places would have passed every visual check on light and shipped a ~1.6:1
 * label on dark.
 *
 * So both bars are asserted per theme: the label must be readable ON the pill,
 * and the pill must be visible AGAINST the card, or "selected" stops meaning
 * anything.
 */
const WHITE = "#FFFFFF";
const DARK_SELECTED_FILL = "#007D5E";

/** WCAG 1.4.3 AA for the label. */
const TEXT_MINIMUM = 4.5;
/** WCAG 1.4.11 for the pill's own boundary against the card behind it. */
const UI_MINIMUM = 3;

function relativeLuminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map(
    (at) => parseInt(value.slice(at, at + 2), 16) / 255,
  );
  const [r, g, b] = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (x, y) => y - x,
  );
  return (high + 0.05) / (low + 0.05);
}

describe("the selected direction pill carries a readable white label", () => {
  it("light: white reads on the accent fill", () => {
    expect(contrast(WHITE, lightColors.accent)).toBeGreaterThanOrEqual(
      TEXT_MINIMUM,
    );
  });

  it("dark: white reads on the deep fill", () => {
    expect(contrast(WHITE, DARK_SELECTED_FILL)).toBeGreaterThanOrEqual(
      TEXT_MINIMUM,
    );
  });

  it("light: the pill is visible against the card", () => {
    expect(contrast(lightColors.accent, lightColors.card)).toBeGreaterThanOrEqual(
      UI_MINIMUM,
    );
  });

  it("dark: the pill is visible against the card", () => {
    expect(contrast(DARK_SELECTED_FILL, darkColors.card)).toBeGreaterThanOrEqual(
      UI_MINIMUM,
    );
  });
});

describe("the tokens that must NOT be reached for here", () => {
  it("dark accent is a light mint — white on it would fail", () => {
    /*
     * Pinned as the reason the fill is per-theme rather than `colors.accent`
     * in both. If this ever starts passing, `accent` has changed meaning on
     * dark and the fill above should be revisited rather than left as a
     * literal.
     */
    expect(contrast(WHITE, darkColors.accent)).toBeLessThan(TEXT_MINIMUM);
  });

  it("the brand mint cannot carry white in either theme", () => {
    expect(contrast(WHITE, lightColors.primary)).toBeLessThan(TEXT_MINIMUM);
    expect(contrast(WHITE, darkColors.primary)).toBeLessThan(TEXT_MINIMUM);
  });
});
