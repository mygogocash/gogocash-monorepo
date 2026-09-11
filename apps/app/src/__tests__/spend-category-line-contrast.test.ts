import { SPEND_CATEGORY_HUES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  CATEGORY_HUES_IN_USE,
  spendCategoryLine,
} from "@mobile/spend/spendCategoryLine";

/*
 * An unpicked category chip draws its hue as a 1px border. Measured against the
 * white card, every one of the twelve lands between 1.53:1 and 2.49:1 — Fun and
 * Bonus at 1.53:1 are effectively invisible — where WCAG 1.4.11 wants 3:1 for
 * the boundary of a UI component. The chips are the one control in GoGoSpend
 * that never got the treatment `panelLine` (3.00:1) and `controlLine` (3.76:1)
 * were each tuned to, both stopped deliberately at the threshold.
 *
 * THE HUE ITSELF MUST NOT MOVE. It is the fill behind a picked chip and the
 * donut arc, and `SPEND_CATEGORY_HUES` says the pastels are light on purpose:
 * a chosen chip puts near-black ink on its own colour, and the owner's "dark
 * purple" was pulled a step lighter for exactly that reason. Darkening the hue
 * to fix the border would make the label unreadable and reverse a recorded
 * decision. The border gets its own colour instead — the same move SPEND_BANKS
 * already makes, where three bank hues are darkened for their letters only.
 *
 * Derived rather than a hand-kept table, because the palette's own comment
 * worries about "a future addition" quietly breaking the set. A new hue gets a
 * correct border for free, and these assertions cover it the day it lands.
 */
const LIGHT_CARD = "#FFFFFF";
const DARK_CARD = "#1A1F1D";
/** `onPrimaryDark` — the ink a picked chip puts on its own fill, both themes. */
const PICKED_INK = "#04231B";

/** WCAG 1.4.11 non-text contrast: the boundary of a UI component. */
const UI_MINIMUM = 3;
/** WCAG 1.4.3 AA for the picked chip's label. */
const TEXT_MINIMUM = 4.5;
/*
 * The taste half of this change. On the near-black card the raw pastels measure
 * 6.7:1 to 10.9:1 — never a failure, but the brightest objects on the screen,
 * which is the opposite of premium. Capping the border keeps it plainly visible
 * without it shouting.
 */
const DARK_CEILING = 6;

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

const EVERY_HUE = [
  ...new Set([...CATEGORY_HUES_IN_USE, ...SPEND_CATEGORY_HUES]),
];

describe("category chip borders clear 3:1 on the light card", () => {
  it.each(EVERY_HUE)("%s reads as a boundary on white", (hue) => {
    expect(
      contrast(spendCategoryLine(hue, false), LIGHT_CARD),
    ).toBeGreaterThanOrEqual(UI_MINIMUM);
  });

  it("covers every hue both palettes offer", () => {
    // A guard on the guard: if either palette grows, this count moves and the
    // per-hue assertions above pick the new one up.
    expect(EVERY_HUE.length).toBeGreaterThanOrEqual(12);
  });
});

describe("category chip borders stay visible but quiet on the dark card", () => {
  it.each(EVERY_HUE)("%s reads as a boundary on the dark card", (hue) => {
    expect(
      contrast(spendCategoryLine(hue, true), DARK_CARD),
    ).toBeGreaterThanOrEqual(UI_MINIMUM);
  });

  it.each(EVERY_HUE)("%s stops shouting on the dark card", (hue) => {
    expect(
      contrast(spendCategoryLine(hue, true), DARK_CARD),
    ).toBeLessThanOrEqual(DARK_CEILING);
  });
});

describe("the hue itself is untouched", () => {
  it.each(EVERY_HUE)("%s still carries near-black ink when picked", (hue) => {
    // The fill and the donut arc keep the shipped value; only the border moved.
    expect(contrast(PICKED_INK, hue)).toBeGreaterThanOrEqual(TEXT_MINIMUM);
  });

  it("moves the border off the hue in both themes", () => {
    expect(spendCategoryLine("#F0A868", false)).not.toBe("#F0A868");
    expect(spendCategoryLine("#F0A868", true)).not.toBe("#F0A868");
  });
});

describe("spendCategoryLine is total", () => {
  it("passes a malformed hue straight back rather than throwing", () => {
    // A member's own category could hold anything the API let through; a colour
    // we cannot parse must not take the chip row down with it.
    expect(spendCategoryLine("not-a-colour", false)).toBe("not-a-colour");
  });
});
