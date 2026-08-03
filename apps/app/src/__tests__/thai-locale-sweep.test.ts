import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  webBrowseShortcuts,
  webDesktopHeaderNavItems,
  webLocaleRegionPanel,
} from "@mobile/design/webDesignParity";

const read = (rel: string) => readFileSync(resolve(__dirname, "..", rel), "utf8");

// Founder (2026-07-12): switching to Thai still showed English on most screens.
// Two failure modes: (1) strings not tc()-wrapped at the render site, and
// (2) tc()-wrapped strings whose English is not a catalog value (silent
// fallback). This suite pins both for the sweep's scope.
function expectAllTranslatedToThai(strings: readonly string[]): void {
  const untranslated = strings.filter((s) => translateCopy(s, "th") === s);
  expect(untranslated).toEqual([]);
}

describe("Thai locale sweep — catalog coverage", () => {
  it("shop detail prose translates", () => {
    expectAllTranslatedToThai([
      "NOTE",
      "within 30 day",
      "within",
      "day",
      // "Expire in {n} days" pill (catalog card + shop detail).
      "Expire in",
      "days",
      // Issue #273: default step subtitles + combined 2-step label.
      "from the following month",
      "after validation",
      "Tracking and confirm",
      "10% Cashback Bonus",
      "No deals available right now",
      "Please favorite us to stay updated on great deals",
      "No merchant details yet",
      "This merchant does not have active cashback details yet.",
      // Live-mode mapper templates (brand prefix dropped so tc can match)
      "Cashback rates, tracking windows, exclusions, and availability can change. Final approval remains subject to the merchant and partner network.",
      "Cashback is tracked through GoGoCash after you open the merchant link and complete an eligible order.",
    ]);
  });

  it("auth + toast error copy translates", () => {
    expectAllTranslatedToThai([
      "Already have an account",
      "Email or password is incorrect. Check them and try again.",
      "That email already has an account. Sign in instead.",
      "Password must be at least 6 characters.",
      "That email doesn't look valid. Check it and try again.",
      "Too many attempts. Please try again later.",
      "Security check failed. Please close and reopen the app, then try again.",
      "That phone number doesn't look valid. Check it and try again.",
      "Sign-in is temporarily unavailable. Please try again later.",
      "Social sign-in isn't available in the app yet. Open GoGoCash in your web browser to continue.",
      "Use email instead",
      "Other ways to sign in",
      "Other ways to sign up",
      "Could not save GoGoTrack settings. Please try again.",
      // Search screen layout/copy must remain localized in the compact mobile presentation.
      "Search brands",
      "Trending searches",
      "Hand-picked stores with standout cashback.",
      "Popular brands",
      // Issue #249 follow-up: recent-history chrome also missing from catalogs.
      "Recent searches",
      "Clear all",
      "Clear recent searches",
      "Explore standout cashback offers.",
      "Cashback up to",
    ]);
  });

  it("error-copy sweep additions translate (fix/app-error-copy)", () => {
    expectAllTranslatedToThai([
      // Parameterized withdraw minimum — template keeps the {min} placeholder so tc() reverse-
      // resolves; the screen interpolates the amount AFTER translation.
      "Minimum withdrawal is {min} THB.",
      // Catalog product-detail not-found + profile photo web-only + social-link next step.
      "We couldn't find this product. It may no longer be available.",
      "Photo upload isn't available in the app yet. You can update your photo on the GoGoCash website.",
      "Try another option or check back later.",
    ]);
  });

  it("discovery empty states and promo titles translate", () => {
    expectAllTranslatedToThai([
      "No brands match those filters.",
      "Try another search or category.",
      "No shops match those filters.",
      "Try another search, category, or shop type.",
      "No categories match that search.",
      "Try another category name.",
      "Trending Brands",
      "Travel Deals are Here!",
      "Makeup Must Have!",
    ]);
  });

  // #1398 — the Shop Now interstitial was a greenfield i18n site: every failure
  // sentence was a bare English literal with no useCopy import in the file. The
  // consent wall is the one a member is most likely to be reading in Thai (it
  // exists because the Terms changed), so its copy is pinned here rather than
  // left to the next sweep.
  it("shop redirect failure copy translates, including the consent remedy", () => {
    expectAllTranslatedToThai([
      "Cashback tracking needs the updated Terms of Service accepted first. Review and accept now, then start this shopping trip again.",
      "Accept the updated Terms",
      "Review Terms now",
      "Accept the updated Terms to shop {brand}",
      "Cashback tracking unavailable",
      "Cashback tracking unavailable for {brand}",
      "Cashback tracking did not activate in time. Trying again usually works.",
      "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.",
      "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
      "Stay on GoGoCash",
      "Try again",
    ]);
  });

  it("region labels translate (the header banner shows them)", () => {
    expectAllTranslatedToThai(webLocaleRegionPanel.regions.map((r) => r.label));
  });

  // #500 — renaming an English label silently drops its Thai: translateCopy resolves by
  // English VALUE through EN_VALUE_TO_KEY, and a renamed string simply misses the index and
  // falls back to the English it was given. No error, no type failure. This is the assertion
  // that makes that loud, so the explore bar can never be relabelled without its catalog pair.
  it("explore bar labels translate (both the mobile shortcuts and the desktop nav)", () => {
    expectAllTranslatedToThai([
      ...webBrowseShortcuts.map((s) => s.label),
      ...webDesktopHeaderNavItems.map((n) => n.label),
    ]);
  });
});

describe("Thai locale sweep — render sites are tc()-wrapped", () => {
  it("shop detail wraps its section chrome", () => {
    const s = read("screens/CustomerShopDetailScreen.tsx");
    for (const needle of [
      'tc("Cashback up to")',
      'tc("Extra Cashback")',
      'tc("Cashback starting from")',
      'tc("up to")',
      'tc("NOTE")',
      'tc("Cashback Tracking Period")',
      'tc("Explore more brands")',
      'tc("Explore more Shops")',
      'tc("Explore more Deals")',
    ]) {
      expect(s).toContain(needle);
    }
    // Tracking steps + fixture-fed copy translate at render.
    expect(s).toContain("tc(step.label)");
    expect(s).toContain("tc(shop.disclaimer)");
  });

  it("the cookie banner and MyCashback sign-in are wrapped", () => {
    expect(read("components/CustomerCookieConsentBanner.tsx")).toContain("useCopy");
    expect(read("screens/CustomerMyCashbackSignInScreen.tsx")).toContain("useCopy");
  });

  it("the region banner translates the country label", () => {
    expect(read("screens/home/DetectedRegionBanner.tsx")).toContain("tc(option.label)");
  });

  it("BrandCard wraps the coupon chip and directories wrap the search pill", () => {
    expect(read("components/BrandCard.tsx")).toMatch(/tc\((props\.label|label)\)/);
    expect(read("screens/discovery/CustomerBrandDirectoryScreen.tsx")).toContain(
      "tc(webHomeSearchPlaceholder)",
    );
  });
});
