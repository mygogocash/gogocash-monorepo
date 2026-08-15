import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { darkColors, lightColors, type ThemeColors } from "@mobile/theme/colorPalettes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const toastSource = fs.readFileSync(
  path.resolve(testDir, "..", "components", "Toast.tsx"),
  "utf8",
);

/*
 * #1421 — the toast painted `backgroundColor: colors.ink` under a hardcoded
 * `colors.white` label. `ink` is the primary TEXT token, so it flips with the
 * theme: #3B3B3B in light, #E8ECEA in dark. The dark-mode toast was therefore
 * near-white text on a near-white pill, which is what the report called "low
 * contrast" and what a screenshot shows as an unreadable pill.
 *
 * Asserted as a computed contrast ratio rather than a string match, because the
 * defect is not "the wrong token name" — it is a PAIR that only works in one
 * theme. Any future recolouring has to survive both.
 *
 * The repo's `check-dark-pairs` guard cannot catch this class: it scans Tailwind
 * utilities in apps/admin, and this is a React Native StyleSheet in apps/app.
 */

/** Relative luminance per WCAG 2.1, from a `#rrggbb` string. */
function relativeLuminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => {
    const srgb = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const [lighter, darker] = a > b ? [a, b] : [b, a];
  return (lighter + 0.05) / (darker + 0.05);
}

/*
 * #1868 — the pill gained variants (success / error / info). Every variant is
 * the SAME shape of pair as the neutral one: a surface token opposite the
 * theme's `background`, with `background` itself as the label. That single
 * invariant is why the table below can be one loop rather than four.
 *
 * The palette has no `success` or `info` token, so the variants are built from
 * what exists. Notably NOT from brand green: colorPalettes.ts:38-43 records the
 * founder accepting white-on-#00CC99 at 2.08:1, and `primary`/`primaryDark`
 * measure 1.84:1 / 2.63:1 against the light-mode label — a "success" toast
 * built on the obvious brand colour would be the least readable thing in the
 * app. `accent` is the green that survives both themes (7.00:1 / 12.81:1).
 */
const VARIANT_SURFACES = [
  ["neutral", "ink"],
  ["success", "accent"],
  ["error", "danger"],
  ["info", "link"],
] as const;

describe("toast contrast (#1421)", () => {
  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)("stays readable in %s mode", (_theme, colors: ThemeColors) => {
    // Mirrors createToastStyles: pill background and label colour.
    const ratio = contrastRatio(colors.background, colors.ink);

    // WCAG AA for body text. The broken pairing scored ~1.05 in dark mode.
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  describe("variant surfaces (#1868)", () => {
    it.each(
      VARIANT_SURFACES.flatMap(([variant, surface]) =>
        (
          [
            ["light", lightColors],
            ["dark", darkColors],
          ] as const
        ).map(([theme, colors]) => [variant, surface, theme, colors] as const),
      ),
    )(
      "%s pill on colors.%s clears AA in %s mode",
      (_variant, surface, _theme, colors: ThemeColors) => {
        const ratio = contrastRatio(colors.background, colors[surface]);
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      },
    );

    it("wires each variant to the surface this test measured", () => {
      // The ratios above are only meaningful if the component actually paints
      // these tokens. Pinning the wiring keeps the two halves from drifting.
      for (const [, surface] of VARIANT_SURFACES) {
        expect(toastSource).toContain(`backgroundColor: colors.${surface}`);
      }
      // Brand green would pass in dark and fail in light — keep it out.
      expect(toastSource).not.toContain("backgroundColor: colors.primary");
      expect(toastSource).not.toContain("backgroundColor: colors.primaryDark");
    });
  });

  it("pairs the label with the theme, never a fixed white", () => {
    // The specific regression: a literal white label over a theme-flipping
    // surface reads only in whichever theme happens to make the surface dark.
    expect(toastSource).toContain("color: colors.background");
    expect(toastSource).not.toContain("color: colors.white");
  });

  it("lifts the pill clear of the bottom navigation", () => {
    // The other half of the report — the pill could land behind the tab bar on
    // the very screens that raise one.
    //
    // This originally pinned the static `mobileShellLayout.bottomNavClearance`.
    // That constant turned out to BE the remaining defect rather than the fix:
    // the nav occupies `86 + max(16, inset)`, so 108 sat under it on every
    // device with a home indicator. Clearance is derived from the live inset
    // now — see getToastBottomClearance and toast-safe-area-clearance.test.ts.
    expect(toastSource).toContain("getToastBottomClearance(insets.bottom)");
    expect(toastSource).not.toContain(
      "paddingBottom: mobileShellLayout.bottomNavClearance",
    );
  });
});
