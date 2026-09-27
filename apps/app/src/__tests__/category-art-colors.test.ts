import { CATEGORY_ICON_KEYS } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors, type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  CATEGORY_TONE_KEYS,
  artPaletteFromTone,
  getCategoryArtPalette,
  getCategoryHueService,
  getCategoryTone,
} from "@mobile/theme/categoryColors";
import { getServiceArtPalette } from "@mobile/theme/serviceColors";

/*
 * Category art colours (theme/categoryColors.ts). The category directory card
 * paints the art on a category-tinted plate inside the card, so in both themes:
 * - the plate must read as a tinted panel against the card around it;
 * - the illustration's body must keep a 3:1 edge on its plate;
 * - the category glyph colour (`fg`) must clear 3:1 (WCAG 1.4.11) on the plate
 *   and on the card, like the service hues in service-colors.test.ts.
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

/**
 * The card surface behind the image frame: light cards are white at 90% over
 * the page (customerDiscoveryStyles categoryDirectoryCard), dark cards are
 * `colors.card`. Composited to an opaque hex so it can be measured.
 */
function cardSurface(colors: ThemeColors): string {
  if (colors.isDark) return colors.card;
  const page = [1, 3, 5].map((index) => Number.parseInt(colors.background.slice(index, index + 2), 16));
  return `#${page
    .map((value) => Math.round(255 * 0.9 + value * 0.1).toString(16).padStart(2, "0"))
    .join("")}`;
}

const THEMES = [
  ["light", lightColors],
  ["dark", darkColors],
] as const;

describe("category art colours", () => {
  it("given the contracts allow-list > then every CATEGORY_ICON_KEY has exactly one tone", () => {
    expect([...CATEGORY_TONE_KEYS].sort()).toEqual([...CATEGORY_ICON_KEYS].sort());
  });

  for (const [theme, colors] of THEMES) {
    it(`given the ${theme} palette > then every category glyph clears 3:1 on its plate and on the card`, () => {
      const failures: string[] = [];
      for (const key of CATEGORY_ICON_KEYS) {
        const tone = getCategoryTone(colors, key);
        for (const [pair, fg, bg] of [
          ["fg/plate", tone.fg, tone.plate],
          ["fg/card", tone.fg, colors.card],
          ["onSolid/solid", tone.onSolid, tone.solid],
        ] as const) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 3) failures.push(`${key} ${pair} ${ratio.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });

    it(`given the ${theme} palette > then every art plate reads as a tinted panel on the card, never a blank frame`, () => {
      const card = cardSurface(colors);
      const failures: string[] = [];
      for (const key of CATEGORY_ICON_KEYS) {
        const { plate } = getCategoryTone(colors, key);
        const ratio = contrastRatio(plate, card);
        // A large pastel field, not a graphic, so no 3:1 rule applies; the
        // floor catches a retune toward the card colour that would leave the
        // art floating on nothing. Palest approved plate: sports, light ≈ 1.10.
        if (ratio < 1.08) failures.push(`${key} plate/card ${ratio.toFixed(3)}`);
      }
      expect(failures).toEqual([]);
    });

    it(`given the ${theme} palette > then every illustration body keeps a 3:1 edge against its plate`, () => {
      const failures: string[] = [];
      for (const key of CATEGORY_ICON_KEYS) {
        const tone = getCategoryTone(colors, key);
        // The body gradient runs light → base; one end must stand off the plate.
        const edge = Math.max(
          contrastRatio(tone.art.light, tone.plate),
          contrastRatio(tone.art.base, tone.plate),
        );
        if (edge < 3) failures.push(`${key} body/plate ${edge.toFixed(2)}`);
      }
      expect(failures).toEqual([]);
    });
  }

  it("given categories > then each owns a distinct glyph hue and plate so colour alone can tell them apart", () => {
    for (const [, colors] of THEMES) {
      const tones = CATEGORY_ICON_KEYS.map((key) => getCategoryTone(colors, key));
      expect(new Set(tones.map((tone) => tone.fg)).size).toBe(CATEGORY_ICON_KEYS.length);
      expect(new Set(tones.map((tone) => tone.plate)).size).toBe(CATEGORY_ICON_KEYS.length);
    }
  });

  it("given the art palette > then it is identical in light and dark (only the plate re-tints)", () => {
    for (const key of CATEGORY_ICON_KEYS) {
      const light = getCategoryTone(lightColors, key);
      const dark = getCategoryTone(darkColors, key);
      expect(dark.art, key).toEqual(light.art);
      expect(light.art, key).toEqual(getCategoryArtPalette(key));
      expect(dark.plate, key).not.toBe(light.plate);
    }
  });

  it("given a category that borrows a service hue > then its art palette is exactly that service's art palette", () => {
    let borrowed = 0;
    for (const key of CATEGORY_ICON_KEYS) {
      const service = getCategoryHueService(key);
      if (!service) continue;
      borrowed += 1;
      expect(getCategoryArtPalette(key), key).toEqual(getServiceArtPalette(service));
    }
    expect(borrowed).toBeGreaterThan(0);
    // artPaletteFromTone is the shared derivation, not a lookalike.
    expect(artPaletteFromTone(getCategoryTone(lightColors, "travel"))).toEqual(
      getServiceArtPalette("travel"),
    );
  });

  it("given an unknown category key > then it falls back to the neutral default tone", () => {
    for (const [, colors] of THEMES) {
      expect(getCategoryTone(colors, "not-a-key")).toEqual(getCategoryTone(colors, "default"));
    }
    expect(getCategoryArtPalette("not-a-key")).toEqual(getCategoryArtPalette("default"));
  });
});
