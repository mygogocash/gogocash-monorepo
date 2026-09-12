import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * Founder call 2026-08-22: selected brand-category chips get a WHITE label and icon.
 *
 * White on the chip's old fill — primaryDark #00AA80 — is 2.97:1. The label is
 * 14pt body text, which WCAG counts as normal text (4.5:1). The light-mode fill
 * therefore deepens one step to `accent` #005D46, where white is 7.91:1. Dark
 * mode keeps the near-black onPrimaryDark label because white on mint is ~1.8:1.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const channels = [0, 2, 4]
    .map((index) => parseInt(normalized.slice(index, index + 2), 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first: string, second: string): number {
  const [lighter, darker] = [
    relativeLuminance(first),
    relativeLuminance(second),
  ].sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
}

function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

const AA_NORMAL_TEXT = 4.5;
const discovery = read("src/screens/discovery/customerDiscoveryStyles.ts");
const categoryDetail = read("src/screens/CustomerCategoryDetailScreen.tsx");
const brandAside = read("src/screens/discovery/BrandDirectoryCategoryAside.tsx");
const shopAside = read("src/screens/discovery/ShopDirectoryCategoryAside.tsx");
const productSidebar = read("src/screens/discovery/ProductDiscoverySidebar.tsx");

/*
 * BRAND ALIGNMENT, 2026-09-12 — supersedes the 2026-08-22 call recorded above.
 *
 * That call deepened the light fill to `accent` so a white label sat on it at 7.91:1, and
 * left dark mode near-black because no dark-palette green carries white. The founder has
 * since asked for ONE brand-green button app-wide, so these chips are `colors.primary` +
 * `colors.onPrimary` in both themes. The label-token rule moved to `on-primary-label`,
 * which lists each of these labels.
 *
 * What stays here: every selected chip AND its icon read the brand pair — no bespoke green,
 * no raw white — and the contrast cost is recorded.
 */
describe("Selected category chip — one brand green, both themes", () => {
  const activeFills: ReadonlyArray<readonly [string, string]> = [
    [discovery, "shopDirectoryCategoryButtonActive"],
    [discovery, "productDiscoverySidebarButtonActive"],
    [categoryDetail, "categoryNavItemActive"],
  ];

  it("every selected chip is filled with the brand token", () => {
    for (const [source, name] of activeFills) {
      const body = styleBody(source, name);
      expect(body).toContain("backgroundColor: colors.primary");
      expect(body).not.toContain("colors.accent");
    }
  });

  it("the icon reads the same token as the label beside it", () => {
    for (const source of [brandAside, shopAside, productSidebar]) {
      expect(source).toContain("colors.onPrimary");
      // The old per-theme pair is exactly how icon and label drifted apart before.
      expect(source).not.toContain(
        "pickThemed(colors, colors.white, colors.onPrimaryDark)",
      );
    }
  });

  it("records what the brand green costs, rather than pretending it clears AA", () => {
    /*
     * A FACT about the chosen pair, not a threshold — the same shape `on-primary-label`
     * uses. White on #00CC99 is 2.08:1, under the 4.5:1 normal-text bar. If the brand green
     * is ever retuned this figure moves and the assertion fails, which is the moment to
     * re-ask the question rather than quietly inherit the old answer.
     */
    for (const colors of [lightColors, darkColors]) {
      expect(contrast(colors.onPrimary, colors.primary)).toBeCloseTo(2.08, 1);
    }
  });

  it("the deeper green it replaced would have carried white", () => {
    expect(
      contrast(lightColors.white, lightColors.accent),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
});

describe("Selected sort-by chip — one brand green", () => {
  it("every sort pill is filled with the brand token", () => {
    for (const name of ["shopDirectoryPillActive", "productDiscoveryPillActive"]) {
      const body = styleBody(discovery, name);
      expect(body).toContain("backgroundColor: colors.primary");
      expect(body).not.toContain("colors.accent");
    }
  });
});
