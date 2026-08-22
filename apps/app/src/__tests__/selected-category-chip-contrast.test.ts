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

describe("Selected category chip — white label and icon", () => {
  it("light > selected fill deepens to accent so white can sit on it", () => {
    expect(styleBody(discovery, "shopDirectoryCategoryButtonActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
    expect(styleBody(discovery, "productDiscoverySidebarButtonActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
    expect(styleBody(categoryDetail, "categoryNavItemActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
  });

  it("light > selected label is white", () => {
    expect(styleBody(discovery, "shopDirectoryCategoryTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    expect(styleBody(discovery, "productDiscoverySidebarTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    expect(styleBody(categoryDetail, "categoryNavTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
  });

  it("light > selected glyph uses the same white", () => {
    expect(brandAside).toContain(
      "active ? pickThemed(colors, colors.white, colors.onPrimaryDark) : colors.accent",
    );
    expect(shopAside).toContain(
      "active ? pickThemed(colors, colors.white, colors.onPrimaryDark) : colors.accent",
    );
    expect(productSidebar).toContain(
      "active ? pickThemed(colors, colors.white, colors.onPrimaryDark) : colors.accent",
    );
    expect(categoryDetail).toContain(
      "pickThemed(colors, colors.white, colors.onPrimaryDark)",
    );
    expect(categoryDetail).toMatch(
      /const iconColor = active\s*\n\s*\? pickThemed\(colors, colors.white, colors.onPrimaryDark\)/,
    );
  });

  it("light > white on the selected chip clears AA for normal text", () => {
    expect(
      contrast(lightColors.white, lightColors.accent),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it("light > the fill it replaced could NOT have carried white", () => {
    expect(contrast(lightColors.white, lightColors.primaryDark)).toBeLessThan(
      AA_NORMAL_TEXT,
    );
  });

  it("dark > keeps the near-black label, because white would be unreadable there", () => {
    expect(styleBody(discovery, "shopDirectoryCategoryTextActive")).toContain(
      "colors.onPrimaryDark",
    );
    expect(
      contrast(darkColors.white, darkColors.primaryDark),
    ).toBeLessThan(AA_NORMAL_TEXT);
  });

  it("dark > the pairing it does use still clears AA", () => {
    expect(
      contrast(darkColors.onPrimaryDark, darkColors.primaryDark),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
});

/*
 * Founder call 2026-08-22 (follow-up): Sort by selected pills must match the
 * category chips — WHITE label on the selected fill. Same fill/label pairing.
 */
describe("Selected sort-by chip — white label", () => {
  it("light > selected sort fill deepens to accent so white can sit on it", () => {
    expect(styleBody(discovery, "shopDirectoryPillActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
    expect(styleBody(discovery, "productDiscoveryPillActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
    expect(styleBody(categoryDetail, "sortPillActive")).toContain(
      "backgroundColor: pickThemed(colors, colors.accent",
    );
  });

  it("light > selected sort label is white", () => {
    expect(styleBody(discovery, "directorySortPillTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    expect(styleBody(discovery, "shopDirectoryPillTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    expect(styleBody(discovery, "productDiscoveryPillTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    expect(styleBody(categoryDetail, "sortPillTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
  });

  it("dark > keeps the near-black sort label", () => {
    expect(styleBody(discovery, "directorySortPillTextActive")).toContain(
      "colors.onPrimaryDark",
    );
    expect(styleBody(discovery, "shopDirectoryPillTextActive")).toContain(
      "colors.onPrimaryDark",
    );
    expect(styleBody(discovery, "productDiscoveryPillTextActive")).toContain(
      "colors.onPrimaryDark",
    );
    expect(styleBody(categoryDetail, "sortPillTextActive")).toContain(
      "colors.onPrimaryDark",
    );
  });
});
