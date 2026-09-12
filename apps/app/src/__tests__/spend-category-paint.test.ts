// apps/app/src/__tests__/spend-category-paint.test.ts
import { SPEND_CATEGORY_HUES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  contrastAgainst,
  luminanceOf,
  parseHex,
} from "@mobile/spend/colourDarkening";
import { CATEGORY_HUES_IN_USE } from "@mobile/spend/spendCategoryLine";
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";

/*
 * The triple exists so one value stops doing two jobs. `hue` keeps its shipped
 * value — it is the donut arc and the picked fill, and the pastels are light on
 * purpose — while `tint` becomes a surface and `onTint` the text guaranteed
 * against it.
 *
 * This is the test the shipped dark-hue confusion would have failed: it
 * computes contrast for all thirteen hues in BOTH themes rather than trusting a
 * colour chosen against one card.
 */
const TEXT_MINIMUM = 4.5;
const EVERY_HUE = [
  ...new Set([...CATEGORY_HUES_IN_USE, ...SPEND_CATEGORY_HUES]),
];

/** `contrastAgainst` takes a LUMINANCE, not a second colour. */
function ratio(a: string, b: string): number {
  const left = parseHex(a);
  const right = parseHex(b);
  if (!left || !right) throw new Error(`unparseable: ${a} / ${b}`);
  return contrastAgainst(left, luminanceOf(right));
}

describe("spendCategoryPaint", () => {
  it.each(EVERY_HUE)("%s keeps its hue untouched", (hue) => {
    for (const isDark of [false, true]) {
      expect(spendCategoryPaint(hue, isDark).hue).toBe(hue);
    }
  });

  it.each(EVERY_HUE)("%s carries readable text on its tint", (hue) => {
    for (const isDark of [false, true]) {
      const paint = spendCategoryPaint(hue, isDark);
      expect(ratio(paint.onTint, paint.tint)).toBeGreaterThanOrEqual(
        TEXT_MINIMUM,
      );
    }
  });

  it("gives the two themes different tints", () => {
    // A tint chosen against a white card is the wrong surface on #0F1110.
    const light = spendCategoryPaint("#F0A868", false).tint;
    const dark = spendCategoryPaint("#F0A868", true).tint;
    expect(light).not.toBe(dark);
  });

  it("passes a malformed hue straight back", () => {
    const paint = spendCategoryPaint("not-a-colour", false);
    expect(paint.hue).toBe("not-a-colour");
    expect(paint.tint).toBe("not-a-colour");
    // Regression guard: `onTint` must degrade to the input too, the same
    // `spendCategoryLine` returns its own input untouched. `onTint` equal to
    // anything OTHER than the input (e.g. left undefined, or silently equal
    // to some other field by accident) would be text painted the exact
    // colour of its own surface — invisible, not just unreadable.
    expect(paint.onTint).toBe("not-a-colour");
  });
});
