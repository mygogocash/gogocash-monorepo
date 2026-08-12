import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/**
 * Owner call 2026-08-12, previewed as "Option A · subtle": darken the light page
 * background one step.
 *
 * At #F6F6F6 the page sat 1.08:1 from the white card surface — close enough that
 * the page and the card blurred into each other and a card's edge was hard to
 * find. #F1F1F1 takes that to 1.13:1: cards read as objects on a page, and the
 * page still reads as white-ish rather than as a grey field.
 *
 * One token, so every light screen follows. The other #F6F6F6 literals in the
 * app are NOT page backgrounds — a hero band inside the Link MyCashback screen,
 * a panel on the MyCashback sign-in screen, and a product-thumbnail border on
 * GoLink — so they are deliberately left alone.
 */
function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("light page background", () => {
  it("is the owner-approved shade", () => {
    expect(lightColors.background).toBe("#F1F1F1");
  });

  it("separates from the white card surface better than it used to", () => {
    const now = ratio(lightColors.background, lightColors.card);
    expect(now).toBeGreaterThan(ratio("#F6F6F6", "#FFFFFF"));
    expect(now).toBeGreaterThanOrEqual(1.12);
  });

  it("stays a background, not a grey field", () => {
    // The owner chose the subtle step over #EDEDED / #E8E8E8. Guard the ceiling
    // so a later "make it pop" nudge is a decision, not a drift.
    expect(ratio(lightColors.background, lightColors.card)).toBeLessThan(1.16);
  });

  it("is still lighter than the card border, so bordered cards keep their edge", () => {
    expect(luminance(lightColors.background)).toBeGreaterThan(luminance(lightColors.border));
  });

  it("leaves the dark page background alone", () => {
    expect(darkColors.background).toBe("#0F1110");
  });
});
