// apps/app/src/__tests__/elevation-tokens.test.ts
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import {
  elevationCss,
  elevationFor,
  materialGlass,
} from "@mobile/theme/elevation";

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
      const radii = LEVELS.map(
        (l) => elevationFor(colors, l).shadowRadius ?? 0,
      );
      for (let i = 1; i < radii.length; i += 1) {
        expect(radii[i]).toBeGreaterThan(radii[i - 1]);
      }
    }
  });

  it("carries a darker shadow on the dark theme than the light one", () => {
    // A light shadow is invisible on a near-black ground.
    expect(
      elevationFor(darkColors, "floating").shadowOpacity ?? 0,
    ).toBeGreaterThan(elevationFor(lightColors, "floating").shadowOpacity ?? 0);
  });
});

describe("elevationCss", () => {
  it("gives the ground no shadow at all", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(elevationCss(colors, "ground")).toBe("none");
    }
  });

  it.each(LEVELS.filter((level) => level !== "ground"))(
    "matches elevationFor's own numbers for %s in both themes",
    (level) => {
      for (const colors of [lightColors, darkColors]) {
        const { shadowOffset, shadowOpacity, shadowRadius } = elevationFor(
          colors,
          level,
        );
        const css = elevationCss(colors, level);
        // Same three numbers `elevationFor` returns, spelled as the CSS
        // shorthand piece 2 needs on web instead of the deprecated per-prop form.
        expect(css).toBe(
          `${shadowOffset!.width}px ${shadowOffset!.height}px ${shadowRadius}px rgba(0, 0, 0, ${shadowOpacity})`,
        );
      }
    },
  );
});

describe("materialGlass", () => {
  it("gives an opaque fallback colour for where blur is unavailable", () => {
    for (const colors of [lightColors, darkColors]) {
      const glass = materialGlass(colors);
      // The three screens already using expo-blur degrade this way.
      expect(glass.backgroundColor).toMatch(/^(#|rgba)/);
      expect(glass.blurIntensity).toBeGreaterThan(0);
      expect(glass.blurCssPx).toBeGreaterThan(0);
    }
  });

  it("keeps the fallback visibly translucent, not opaque or invisible", () => {
    // The ~70% alpha is a deliberate decision (GLASS_FALLBACK_ALPHA in
    // elevation.ts) — this pins the band, not the exact value, so the test
    // doesn't need updating every time that constant is tuned, but a
    // `backgroundColor` that satisfies only "looks like a colour string"
    // (e.g. `rgba(0, 0, 0, 0)`, fully transparent) would still slip past a
    // bare regex check.
    for (const colors of [lightColors, darkColors]) {
      const match = /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(
        materialGlass(colors).backgroundColor,
      );
      expect(match).not.toBeNull();
      const alpha = Number(match![1]);
      expect(alpha).toBeGreaterThan(0.5);
      expect(alpha).toBeLessThan(1);
    }
  });
});
