import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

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

function styleBlock(source: string, name: string): string {
  const start = source.indexOf(`${name}: {`);
  if (start < 0) return "";
  const end = source.indexOf("},", start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
}

const onPrimaryDarkStyles = [
  ["src/components/CustomerRouteState.tsx", "actionText"],
  ["src/screens/CustomerAccountSettingsScreen.tsx", "pdpaPrimaryButtonText"],
  ["src/screens/CustomerCategoryDetailScreen.tsx", "categoryNavTextActive"],
  ["src/screens/CustomerCategoryDetailScreen.tsx", "sortPillTextActive"],
  ["src/screens/CustomerCreditScoreScreen.tsx", "boostButtonText"],
  ["src/screens/CustomerCreditScoreScreen.tsx", "stateButtonText"],
  ["src/billing/GoGoPassBrandedCheckout.tsx", "primaryActionText"],
  ["src/screens/CustomerProfilePhoneScreen.tsx", "primaryActionText"],
  ["src/screens/CustomerSubscriptionScreen.tsx", "primaryActionText"],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "productDiscoverySidebarTextActive",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "productDiscoveryPillTextActive",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "productDiscoveryShopNowText",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "productDiscoveryTermsCloseText",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "shopDirectoryCategoryTextActive",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "shopDirectoryPillTextActive",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "directorySortPillTextActive",
  ],
  [
    "src/screens/discovery/customerDiscoveryStyles.ts",
    "discoverCategoryTextActive",
  ],
  ["src/screens/discovery/customerDiscoveryStyles.ts", "productShopButtonText"],
] as const;

/*
 * `CustomerReferralScreen`'s copy controls left this list on 2026-08-14.
 *
 * The invite link sat in a solid `primaryDark` fill that read as a primary button while it
 * only copied. The founder aligned the card to the app's DEFAULT BOX — white, bordered, 44
 * tall — so the surface underneath those labels and icons is no longer a green fill and the
 * semantic-foreground rule stops describing them. Their new pairing (ink and primaryDark on
 * `colors.card`) is asserted by `referral-earn-card-aligned`. The guarantee moved with the
 * surface; it did not lapse.
 *
 * `CustomerQuestScreen > historyChipTextActive` left this list on 2026-08-14.
 *
 * The founder asked for a WHITE label on the selected period chip, and white on
 * primaryDark is 2.97:1 — so the chip's LIGHT-mode fill moved off primaryDark to the
 * deeper `accent`, where white is 7.91:1. It is no longer a primaryDark surface in light
 * mode, so the semantic-foreground rule no longer describes it.
 *
 * Its dark half still uses primaryDark + onPrimaryDark, and BOTH halves are held to the
 * same 4.5:1 bar by `quest-period-chip-contrast` — the guarantee moved, it did not lapse.
 */

const crossFileIconContracts = [
  [
    "src/screens/CustomerCategoryDetailScreen.tsx",
    "active ? colors.onPrimaryDark : colors.accent",
  ],
  [
    "src/screens/discovery/BrandDirectoryCategoryAside.tsx",
    "active ? colors.onPrimaryDark : colors.accent",
  ],
  [
    "src/screens/discovery/ProductDiscoveryCard.tsx",
    "color={colors.onPrimaryDark}",
  ],
  [
    "src/screens/discovery/ProductDiscoverySidebar.tsx",
    "active ? colors.onPrimaryDark : colors.accent",
  ],
  [
    "src/screens/discovery/ShopDirectoryCategoryAside.tsx",
    "active ? colors.onPrimaryDark : colors.accent",
  ],
] as const;

describe("semantic foregrounds on action fills", () => {
  it("onPrimaryDark clears WCAG AA in both palettes", () => {
    expect(
      contrast(darkColors.primaryDark, darkColors.onPrimaryDark),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(lightColors.primaryDark, lightColors.onPrimaryDark),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("every known primaryDark label uses the semantic foreground", () => {
    for (const [relativePath, styleName] of onPrimaryDarkStyles) {
      const block = styleBlock(read(relativePath), styleName);
      expect(block, `${relativePath} > ${styleName} must exist`).not.toBe("");
      expect(
        block,
        `${relativePath} > ${styleName} must use onPrimaryDark`,
      ).toContain("color: colors.onPrimaryDark");
      expect(block).not.toContain("color: colors.white");
    }
  });

  it("cross-file icons on primaryDark use the same semantic foreground", () => {
    for (const [relativePath, expectedSource] of crossFileIconContracts) {
      expect(read(relativePath), relativePath).toContain(expectedSource);
    }
  });

  it("disabled actions use a distinct accessible foreground/background pair", () => {
    expect(
      contrast(darkColors.disabledAction, darkColors.onDisabledAction),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(lightColors.disabledAction, lightColors.onDisabledAction),
    ).toBeGreaterThanOrEqual(4.5);

    const phone = read("src/screens/CustomerProfilePhoneScreen.tsx");
    expect(styleBlock(phone, "primaryActionDisabled")).toContain(
      "backgroundColor: colors.disabledAction",
    );
    expect(styleBlock(phone, "primaryActionTextDisabled")).toContain(
      "color: colors.onDisabledAction",
    );
    expect(phone).toContain("styles.primaryActionTextDisabled");
  });
});
