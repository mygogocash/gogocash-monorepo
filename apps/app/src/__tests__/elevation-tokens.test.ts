// apps/app/src/__tests__/elevation-tokens.test.ts
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { elevationFor, materialGlass } from "@mobile/theme/elevation";

/*
 * Depth becomes the hierarchy. GoGoSpend had two levels — flat cards and one
 * gradient-washed panel — so border and radius were spent on every block and
 * nothing was ever lifted.
 *
 * Shadows are theme-aware because a dark ground cannot show a light shadow:
 * light leans on soft spread, dark on darker and tighter.
 */
const LEVELS = ["ground", "card", "raised", "floating"] as const;

describe("elevationFor", () => {
  it("gives the ground no shadow at all", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(elevationFor(colors, "ground").shadowOpacity).toBe(0);
    }
  });

  it.each(LEVELS)("returns a style for %s in both themes", (level) => {
    for (const colors of [lightColors, darkColors]) {
      const style = elevationFor(colors, level);
      expect(typeof style.shadowRadius).toBe("number");
      expect(typeof style.elevation).toBe("number");
    }
  });

  it("lifts each level further than the one below it", () => {
    for (const colors of [lightColors, darkColors]) {
      const radii = LEVELS.map((l) => elevationFor(colors, l).shadowRadius ?? 0);
      for (let i = 1; i < radii.length; i += 1) {
        expect(radii[i]).toBeGreaterThan(radii[i - 1]);
      }
    }
  });

  it("carries a darker shadow on the dark theme than the light one", () => {
    // A light shadow is invisible on a near-black ground.
    expect(elevationFor(darkColors, "floating").shadowOpacity ?? 0).toBeGreaterThan(
      elevationFor(lightColors, "floating").shadowOpacity ?? 0,
    );
  });
});

describe("materialGlass", () => {
  it("gives an opaque fallback colour for where blur is unavailable", () => {
    for (const colors of [lightColors, darkColors]) {
      const glass = materialGlass(colors);
      // The three screens already using expo-blur degrade this way.
      expect(glass.backgroundColor).toMatch(/^(#|rgba)/);
      expect(glass.blurAmount).toBeGreaterThan(0);
    }
  });
});
