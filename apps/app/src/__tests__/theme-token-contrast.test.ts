import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * UX-01 — semantic foreground/background pairs, both themes.
 *
 * Token hexes are cross-package pinned (brand-shell equality, web parity), so
 * this file guards the pairs that pass and records the measured cost of the
 * ones that do not — same "recorded fact, not threshold" treatment the
 * on-primary regime uses for white-on-mint (2.08:1, founder call 2026-08-14).
 * Changing a failing pair means changing a pinned hex on purpose, with a
 * Fronk preview decision (UX-01-AC06) — never a silent numeric drift.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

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

describe("theme token pairs that clear WCAG AA (UX-01-AC01)", () => {
  it.each([
    ["ink", "card"],
    ["link", "card"],
    ["danger", "card"],
    ["accent", "card"],
  ] as const)("%s on card clears 4.5:1 in both themes", (fg, bg) => {
    expect(contrastRatio(lightColors[fg], lightColors[bg])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkColors[fg], darkColors[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it("secondary text clears 4.5:1 on card and field in dark mode", () => {
    expect(contrastRatio(darkColors.muted, darkColors.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkColors.muted, darkColors.field)).toBeGreaterThanOrEqual(4.5);
  });

  it("warning text clears 4.5:1 on its soft fill in dark mode", () => {
    expect(
      contrastRatio(darkColors.warning, darkColors.warningSoft),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("measured costs, recorded as facts (UX-01-AC01/AC06)", () => {
  it("records light muted on card rather than pretending it clears AA", () => {
    // 4.00:1. Pinned to the web hex (#7F7F7F, web-design-parity) — clearing it
    // needs a joint web+app hex change with a Fronk preview decision, not a
    // unilateral mobile retune.
    expect(contrastRatio(lightColors.muted, lightColors.card)).toBeCloseTo(4.0, 1);
  });

  it("records light warning on its soft fill rather than pretending it clears AA", () => {
    // 3.98:1. The only colors.warning text sits on the GoGoSpend import
    // screen — out of scope for this plan — so this stays a fact until that
    // surface is separately scoped.
    expect(
      contrastRatio(lightColors.warning, lightColors.warningSoft),
    ).toBeCloseTo(3.98, 1);
  });
});

describe("redirect-overlay retry label (UX-01-AC02)", () => {
  it("uses the passing near-black pair, not raw white, on the green retry fill", () => {
    const source = read("src/components/ShopRedirectOverlay.tsx");
    expect(source).toContain("retryButtonText");
    const at = source.indexOf("retryButtonText: {");
    expect(at).toBeGreaterThan(-1);
    const block = source.slice(at, at + 400);
    expect(block).toContain("color: colors.onPrimaryDark");
    expect(block).not.toContain("colors.white");
  });

  it("records what the pair costs", () => {
    // Hardcoded #00B14F fill (not the brand button, so outside the founder's
    // white-on-green call): onPrimaryDark clears 5.87:1 where white was 2.84:1.
    expect(contrastRatio("#04231B", "#00B14F")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", "#00B14F")).toBeLessThan(4.5);
  });
});

describe("money statuses carry labels, never color alone (UX-01-AC05)", () => {
  it("StatusPill renders a text label for every tone", () => {
    const source = read("src/components/StatusPill.tsx");
    expect(source).toContain("{label}");
    for (const tone of ["success", "pending", "failed", "info", "outline"]) {
      expect(source).toContain(`${tone}Pill`);
      expect(source).toContain(`${tone}Text`);
    }
  });
});
