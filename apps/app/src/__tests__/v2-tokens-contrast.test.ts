import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import {
  v2StatusTone,
  v2Surfaces,
  type StatusToneId,
} from "@mobile/theme/v2Tokens";

/*
 * v2 text pairs are TEXT (chip labels, headlines, money), so they clear WCAG
 * AA 4.5:1 — stricter than the 3:1 graphics bar the service glyphs meet.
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

const TONES: readonly StatusToneId[] = [
  "success",
  "pending",
  "danger",
  "info",
  "neutral",
];

describe("v2 token contrast", () => {
  for (const [theme, colors] of [
    ["light", lightColors],
    ["dark", darkColors],
  ] as const) {
    it(`given the ${theme} palette > then every status chip label clears 4.5:1 on its tint and on the card`, () => {
      const failures: string[] = [];
      for (const tone of TONES) {
        const { fg, tint } = v2StatusTone(colors, tone);
        for (const [pair, bg] of [
          ["tint", tint],
          ["card", colors.card],
        ] as const) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) failures.push(`${tone}/${pair} ${ratio.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });

    it(`given the ${theme} palette > then strong ink clears 4.5:1 on the v2 page and card`, () => {
      const surfaces = v2Surfaces(colors);
      expect(contrastRatio(surfaces.inkStrong, surfaces.page)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(surfaces.inkStrong, colors.card)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
