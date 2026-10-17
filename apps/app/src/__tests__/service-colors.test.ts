import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import {
  SERVICE_TONE_IDS,
  getServiceTone,
} from "@mobile/theme/serviceColors";

/*
 * v2 service hues: colour is how a member finds a service before reading it,
 * so every glyph must stay visible (WCAG 1.4.11, 3:1 for graphics) on its own
 * plate, on the card, and as a white glyph on the vivid fill — in both themes.
 */
function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

describe("v2 service colours", () => {
  for (const [theme, colors] of [
    ["light", lightColors],
    ["dark", darkColors],
  ] as const) {
    it(`given the ${theme} palette > then every service glyph clears 3:1 on its plate, the card and as white-on-solid`, () => {
      const failures: string[] = [];
      for (const id of SERVICE_TONE_IDS) {
        const tone = getServiceTone(colors, id);
        const pairs = [
          ["fg/tint", tone.fg, tone.tint],
          ["fg/card", tone.fg, colors.card],
          ["onSolid/solid", tone.onSolid, tone.solid],
        ] as const;
        for (const [pair, fg, bg] of pairs) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 3) failures.push(`${id} ${pair} ${ratio.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it("given services > then each owns a distinct hue so colour alone can tell them apart", () => {
    const fgs = SERVICE_TONE_IDS.map((id) => getServiceTone(lightColors, id).fg);
    expect(new Set(fgs).size).toBe(fgs.length);
  });

  it("given an unknown service id > then it falls back to the neutral More tone instead of borrowing a brand hue", () => {
    expect(getServiceTone(lightColors, "not-a-service")).toEqual(
      getServiceTone(lightColors, "more"),
    );
  });
});
