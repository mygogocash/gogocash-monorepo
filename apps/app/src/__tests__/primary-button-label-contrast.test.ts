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

/*
 * Brand alignment, 2026-09-12. The founder asked for ONE brand-green button across the app,
 * so every live `primaryDark` ACTION fill moved to `colors.primary` and its label to
 * `colors.onPrimary`. Nine entries left this list for `ON_PRIMARY_LABELS` in
 * `on-primary-label`, which holds them to the single-token rule — the guarantee moved with
 * the surface, exactly as it did for the category asides before them.
 *
 * `productShopButton` / `productShopButtonText` were deleted the same day: no production JSX
 * ever rendered them, so this guard had been defending unreachable code. `knip` could not see
 * it — a StyleSheet key is not an export.
 *
 * WHAT IS LEFT IS THE ONE SURFACE THE RULE STILL DESCRIBES. `earnBand` is not a button, so it
 * kept its `primaryDark` fill when the buttons left, and its two labels are the only text in
 * the app still sitting on that fill. Their pairing was measured in the running app on
 * 2026-09-10 — 9.25:1 dark, 5.60:1 light, against white's 1.80:1 — so this is exactly the
 * case the semantic-foreground rule exists to hold.
 */
const onPrimaryDarkStyles = [
  ["src/screens/CustomerReferralScreen.tsx", "earnBandTitle"],
  ["src/screens/CustomerReferralScreen.tsx", "earnBandBody"],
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
 * Category asides (`shopDirectoryCategoryTextActive`,
 * `productDiscoverySidebarTextActive`, `categoryNavTextActive`) left this list
 * on 2026-08-22. The founder asked for WHITE label + icon on the selected
 * category chip; white on primaryDark is 2.97:1, so the light-mode fill moved
 * to `accent` and the guarantee lives in `selected-category-chip-contrast`.
 *
 * Sort-by pills (`directorySortPillTextActive`, `shopDirectoryPillTextActive`,
 * `productDiscoveryPillTextActive`, `sortPillTextActive`) left this list the
 * same day. Founder follow-up: selected Sort by text must be white like the
 * category chips. Same fill/label pairing; same contrast file.
 *
 * `CustomerQuestScreen > historyChipTextActive` left this list on 2026-08-14.
 *
 * The founder asked for a WHITE label on the selected period chip, and white on
 * primaryDark is 2.97:1 — so the chip's LIGHT-mode fill moved off primaryDark to the
 * deeper `accent`, where white is 7.91:1. It is no longer a primaryDark surface in light
 * mode, so the semantic-foreground rule no longer describes it.
 *
 * SUPERSEDED 2026-09-12: both halves are now the brand green with `colors.onPrimary`, so
 * neither is a primaryDark surface and neither clears 4.5:1. `quest-period-chip-contrast`
 * no longer asserts that bar for this chip — it records the 2.08:1 cost as a fact instead.
 */

/*
 * Emptied by the 2026-09-12 brand alignment. Its only entry — ProductDiscoveryCard's
 * ArrowRightIcon — moved to `ON_PRIMARY_ICONS` in `on-primary-label` along with the button
 * it sits in, which is now a `colors.primary` fill. The rule did not lapse; it changed guard.
 */
const crossFileIconContracts: ReadonlyArray<readonly [string, string]> = [] as const;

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
