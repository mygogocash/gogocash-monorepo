import { describe, expect, it } from "vitest";

import { GUIDE, GUIDE_DARK, type GuideColor } from "@mobile/design/guide/guideTokens";
import { guideDayPaletteReads } from "@mobile/test-support/guideDarkGuard";

/*
 * Design-mix dark mode (owner, 2026-10-18: "fix the dark mode as well").
 * Guide pages stayed white at night because they read GUIDE, the day palette,
 * directly, much of it frozen in module-level StyleSheet.create. The kit now
 * reads useGuide() / useGuideStyles(); each area's own guard test
 * (guide-dark-<area>.test.ts) holds its folders to the same rule.
 */

/** Hex or rgb → relative luminance (WCAG 2). */
function luminance(colour: string): number {
  const hex = colour.replace("#", "");
  const channels = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("design-mix dark mode · guard", () => {
  it("source > given the guide kit > no colour is read from the day palette directly", () => {
    expect(guideDayPaletteReads(["src/design/guide"]), "read colours from useGuide() / useGuideStyles(), or GUIDE_ON_BAND on the green band").toEqual([]);
  });

  it("palette > given night > the page, cards and words all change, and the band's own colours stay", () => {
    const changes: GuideColor[] = ["ink", "ink2", "ink3", "line", "surface", "page", "card", "tint", "green", "greenText"];
    for (const key of changes) expect(GUIDE_DARK[key], key).not.toBe(GUIDE[key]);
    const stays: GuideColor[] = ["white", "button", "gold", "heart", "badge", "onBandWords", "lineBrand", "messengerBrand", "facebookBrand"];
    for (const key of stays) expect(GUIDE_DARK[key], key).toBe(GUIDE[key]);
  });

  it("palette > given night > words read on the page and on cards (WCAG AA, body text AAA)", () => {
    for (const ground of [GUIDE_DARK.page, GUIDE_DARK.card, GUIDE_DARK.surface]) {
      expect(contrast(GUIDE_DARK.ink, ground)).toBeGreaterThanOrEqual(7);
      expect(contrast(GUIDE_DARK.ink2, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(GUIDE_DARK.ink3, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(GUIDE_DARK.greenText, ground)).toBeGreaterThanOrEqual(4.5);
    }
    // Green words and icons on the soft mint discs and strips.
    expect(contrast(GUIDE_DARK.greenText, GUIDE_DARK.tint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(GUIDE_DARK.green, GUIDE_DARK.tint)).toBeGreaterThanOrEqual(3);
    // White words on the dark pills, and the veil's words over a photo.
    expect(contrast(GUIDE_DARK.white, GUIDE_DARK.solid)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(GUIDE.white, GUIDE.solid)).toBeGreaterThanOrEqual(4.5);
    // Amber and red words on their own washes.
    expect(contrast(GUIDE_DARK.amber, GUIDE_DARK.amberBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(GUIDE_DARK.red, GUIDE_DARK.redBg)).toBeGreaterThanOrEqual(4.5);
  });
});
