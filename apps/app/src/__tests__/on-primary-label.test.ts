import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * One label colour for every button wearing the brand green.
 *
 * THE DEFECT THIS EXISTS TO STOP: the founder selected two green buttons — "Add Methods" and
 * the bottom-bar pill — and they disagreed. One had a near-black label, the other white. Across
 * the app it was 38 white against 1 dark, so the same green button said two different things
 * depending on which screen you were on.
 *
 * ROLLED OUT ONE AREA AT A TIME: these lists cover the surfaces converted so far; a screen
 * that adopts the token later adds itself here.
 *
 * THE DECISION: white, on both grounds. White on #00CC99 measures 2.08:1, under the 4.5:1 for
 * normal text and under even the 3:1 large-text floor. The founder was shown that figure twice
 * — on the bottom nav (design D1, where a near-black title at 9.15:1 and a deeper green frame
 * at 5.12:1 were both offered) and again here after a three-option preview — and chose white
 * both times. It is recorded rather than enforced so it reads as a decision; what IS enforced
 * is that every green button reads the same token, which is the part that broke.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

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

/** Every label that sits on a `colors.primary` button, verified against its button's style. */
const ON_PRIMARY_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["ads/DailyBonusCard.tsx", "primaryActionText"],
  ["components/CustomerCookieConsentBanner.tsx", "cookieAcceptText"],
  ["components/CustomerMobileBottomNav.tsx", "bottomNavLabelEmphasized"],
  ["components/CustomerProfileMenu.tsx", "heroWithdrawText"],
  ["components/FavoriteBrandsHero.tsx", "heroButtonText"],
  ["components/LogoutConfirmCard.tsx", "confirmText"],
  ["components/ProfileInfoPanel.tsx", "profileCashbackWithdrawText"],
  ["components/ProfileInfoPanel.tsx", "socialLinkButtonText"],
  ["components/ProfileMyCashbackLinkSection.tsx", "linkedPillText"],
  ["components/golink/GoLinkGuidelineIllustrations.tsx", "stepBadgeText"],
  ["components/shop/ShopCouponDeals.tsx", "useButtonText"],
  ["gototrack/GoGoTrackDetectionBanner.tsx", "buttonText"],
  ["gototrack/GoGoTrackUsageAccessBanner.tsx", "buttonText"],
  ["legal/LegalReacceptanceGate.tsx", "buttonText"],
  ["screens/CustomerAccountSettingsScreen.tsx", "subscriptionButtonText"],
  ["screens/CustomerAccountSetupScreen.tsx", "primaryActionText"],
  ["screens/customerAuth/customerAuthControlStyles.ts", "primaryActionText"],
  ["screens/CustomerGoGoTrackScreen.tsx", "primaryButtonText"],
  ["screens/CustomerGoLinkScreen.tsx", "primaryActionText"],
  ["screens/CustomerGoLinkScreen.tsx", "shopNowText"],
  ["screens/CustomerLinkCashbackScreen.tsx", "linkActionText"],
  ["screens/customerMoneyAction/moneyActionWithdrawStyles.ts", "couponActionText"],
  ["screens/customerMoneyAction/moneyActionStyles.ts", "primaryActionText"],
  ["screens/customerMoneyAction/moneyActionWithdrawStyles.ts", "withdrawPrimaryText"],
  ["screens/CustomerMyCashbackSignInScreen.tsx", "nextButtonText"],
  ["screens/CustomerMyCashbackSignInScreen.tsx", "successContinueText"],
  ["screens/CustomerProfileDetailScreen.tsx", "primaryActionText"],
  ["screens/customerQuest/questScreenStyles.ts", "questRetryText"],
  ["screens/customerQuest/questScreenStyles.ts", "taskRetryText"],
  ["screens/customerShopDetail/shopDetailStyles.ts", "shareButtonText"],
  ["screens/CustomerWalletScreen.tsx", "metricWithdrawText"],
  ["screens/CustomerWithdrawMethodScreen.tsx", "addButtonText"],
  ["screens/discovery/customerDiscoveryStyles.ts", "primaryActionText"],
  ["screens/discovery/customerDiscoveryStyles.ts", "shopXtraBadgeText"],
  ["screens/home/customerHomeStyles.ts", "homePrimaryShopCtaText"],
  ["screens/home/customerHomeStyles.ts", "mobileTabletGoLinkActionText"],
  ["screens/home/customerHomeStyles.ts", "desktopGoLinkGoBadgeText"],
  ["screens/home/customerHomeStyles.ts", "searchResultActionText"],
  ["screens/v2/membership/MembershipPlanCard.tsx", "ctaLabel"],
  ["components/AccountPageShell.tsx", "railLabelActive"],
  ["components/AccountPageShell.tsx", "railSubLabelActive"],
  ["components/AccountPageShell.tsx", "walletWithdrawText"],
  ["components/CustomerRouteState.tsx", "actionText"],
  ["components/GuideWebContent.tsx", "fallbackButtonLabel"],
  ["components/ProfileInfoPanel.tsx", "saveBtnTextActive"],
  ["screens/CustomerAccountSettingsScreen.tsx", "pdpaPrimaryButtonText"],
  ["screens/CustomerCategoryDetailScreen.tsx", "categoryNavTextActive"],
  ["screens/CustomerCreditScoreScreen.tsx", "boostButtonText"],
  ["screens/CustomerCreditScoreScreen.tsx", "stateButtonText"],
  ["screens/CustomerGoGoTrackScreen.tsx", "sectionNavLabelActive"],
  ["screens/customerMoneyAction/moneyActionStyles.ts", "payoutSaveBtnText"],
  ["screens/CustomerProfilePhoneScreen.tsx", "primaryActionText"],
  ["screens/customerQuest/questHistoryStyles.ts", "historyChipTextActive"],
  ["screens/CustomerSubscriptionScreen.tsx", "primaryActionText"],
  ["screens/CustomerWalletCouponsScreen.tsx", "primaryButtonText"],
  ["screens/discovery/customerDiscoveryStyles.ts", "directorySortPillTextActive"],
  ["screens/discovery/customerDiscoveryStyles.ts", "productDiscoveryPillTextActive"],
  ["screens/discovery/customerDiscoveryStyles.ts", "productDiscoveryShopNowText"],
  ["screens/discovery/customerDiscoveryStyles.ts", "productDiscoverySidebarTextActive"],
  ["screens/discovery/customerDiscoveryStyles.ts", "productDiscoveryTermsCloseText"],
  ["screens/discovery/customerDiscoveryStyles.ts", "shopDirectoryCategoryTextActive"],
  ["screens/discovery/customerDiscoveryStyles.ts", "shopDirectoryPageButtonTextActive"],
  ["spend/spendSharedControlStyles.ts", "primaryLabel"],
  ["spend/spendSharedControlStyles.ts", "segmentButtonLabelActive"],
  ["webmcp/ActivateConfirmSheet.tsx", "confirmLabel"],
];

/*
 * Icons on the same buttons — they must not part company with the label beside them.
 *
 * Anchored on the JSX tag (`<AddIcon`), not the bare name: the bare name matches the IMPORT
 * list at the top of the file first, and the 220 characters after that are other imports.
 */
const ON_PRIMARY_ICONS: ReadonlyArray<readonly [string, string]> = [
  ["components/AccountPageShell.tsx", "<BanknoteIcon"],
  // Arrived 2026-09-12 with its button, from `primary-button-label-contrast`.
  ["screens/discovery/ProductDiscoveryCard.tsx", "<ArrowRightIcon"],
  ["components/CustomerMobileBottomNav.tsx", "const color = active"],
  ["screens/CustomerWithdrawMethodScreen.tsx", "<AddIcon"],
  ["screens/CustomerGoGoTrackScreen.tsx", "<ShieldIcon"],
  ["screens/customerMoneyAction/MoneyActionInfoSections.tsx", "<PlusIcon"],
  ["screens/customerShopDetail/ShopReferralCard.tsx", "<ShareIcon"],
  // This file draws TWO search glyphs: one inside the input (on the field, primaryDark) and
  // one in the green submit button. Anchored on the button so the wrong one cannot pass.
  ["screens/search/SearchScreenHeader.tsx", "styles.submitButton"],
];

function styleBody(source: string, name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`));
  expect(match, `${name} is not declared`).not.toBeNull();
  return match![2];
}

describe("the on-primary token", () => {
  it("is white, per the founder's call", () => {
    expect(lightColors.onPrimary).toBe("#FFFFFF");
    expect(darkColors.onPrimary).toBe("#FFFFFF");
  });

  it("records what that costs, rather than pretending it clears AA", () => {
    /*
     * Deliberately asserted as a FACT about the chosen pair, not as a threshold. If someone
     * later retunes the green, this figure moves and the number below stops matching — which
     * is the moment to re-ask the question rather than to quietly inherit the old answer.
     */
    for (const colors of [lightColors, darkColors]) {
      expect(contrastRatio(colors.onPrimary, colors.primary)).toBeCloseTo(2.08, 1);
    }
  });

  it("is its own token, so retuning it does not move other on-green surfaces", () => {
    // `onPrimaryDark` still governs `colors.primaryDark` fills and is held to 4.5:1 by
    // `primary-button-label-contrast`. Collapsing the two would drag that guarantee down.
    expect(lightColors.onPrimary).not.toBe(lightColors.onPrimaryDark);
  });
});

describe("every green button reads it", () => {
  it.each(ON_PRIMARY_LABELS)("%s > %s", (file, name) => {
    const body = styleBody(read(file), name);

    expect(body).toContain("color: colors.onPrimary");
    // A raw literal here is exactly how the two buttons drifted apart in the first place.
    expect(body).not.toContain("color: colors.white");
  });

  it.each(ON_PRIMARY_ICONS)("%s > %s carries the same token", (file, anchor) => {
    const source = read(file);
    const at = source.indexOf(anchor);

    expect(at, `${anchor} is not in ${file}`).toBeGreaterThan(-1);
    expect(source.slice(at, at + 220)).toContain("colors.onPrimary");
  });
});
