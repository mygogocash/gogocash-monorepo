import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { authSendErrorMessages } from "@mobile/i18n/toastMessages";
import {
  webAuthPage,
  webBrowseShortcuts,
  webDesktopHeaderNavItems,
  webLocaleRegionPanel,
} from "@mobile/design/webDesignParity";
import { extractStringRecordValues } from "../test-support/i18nSource";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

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
      "This shop is not offering cashback tracking right now.",
      // Live-mode mapper templates (brand prefix dropped so tc can match)
      "Cashback rates, tracking windows, exclusions, and availability can change. Final approval remains subject to the merchant and partner network.",
      "Cashback is tracked through GoGoCash after you open the merchant link and complete an eligible order.",
      // Upsize highlight box (owner, 2026-09-04).
      "Upsized",
    ]);
  });

  it("upsize highlight date line translates and keeps its placeholder", () => {
    expectAllTranslatedToThai(["Now to {date}"]);
    expect(translateCopy("Now to {date}", "th", { date: "30 ก.ย. 2569" })).toBe(
      "วันนี้ถึง 30 ก.ย. 2569",
    );
  });

  it("auth + toast error copy translates", () => {
    expectAllTranslatedToThai([
      "Already have an account",
      // Current invalidCredentials wording (toastMessages.ts). The overlay key
      // had gone stale against an earlier reword — the pre-reword sentence sat
      // here green while members saw untranslated English. Keep this literal in
      // sync with the source string, not with the catalog.
      "Email or password is incorrect. Try again, or use “Forgot password?” to set a new one.",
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
      "We could not save your choice. Check your connection and try again.",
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

  // GH #1157 closed-beta report: a Thai tester saw the expired-code error in
  // English because `expiredAria` shipped with no catalog entry while its sibling
  // `errorAria` had one. Every branch of getOtpFailureCopy is pinned here so the
  // next unkeyed addition fails the suite instead of a member's sign-in.
  it("phone OTP failure copy translates (GH #1157)", () => {
    expectAllTranslatedToThai([
      webAuthPage.otp.errorAria,
      webAuthPage.otp.expiredAria,
      webAuthPage.otp.label,
      webAuthPage.otp.intro,
      webAuthPage.otp.next,
      webAuthPage.otp.resend,
      webAuthPage.otp.sentTo,
      webAuthPage.otp.changeNumber,
      authSendErrorMessages.unlinkedPhone,
      "This account is disabled. Contact support.",
      "We couldn't verify this sign-in. Please sign in again.",
      "Sign-in is temporarily unavailable. Please try again later.",
      "We couldn't finish signing you in. Please try again.",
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

  /*
   * #1398 — the Shop Now interstitial was a greenfield i18n site: every failure
   * sentence was a bare English literal with no useCopy import in the file. The
   * consent wall is the one a member is most likely to be reading in Thai (it
   * exists because the Terms changed).
   *
   * The overlay's `tc("…")` literals are covered from source by
   * i18n-wave2-tc-coverage. This case covers what that extractor structurally
   * cannot see: `FAILURE_DISCLOSURE` is rendered as
   * `tc(FAILURE_DISCLOSURE[failureKind])`, so not one of its four sentences
   * appears as a tc() literal anywhere. They are read out of the real component
   * rather than restated here — a hand-copied list would keep passing while a
   * renamed sentence dropped its Thai and the member read English (#500).
   */
  it("shop redirect failure disclosures translate, including the consent remedy", () => {
    const disclosures = extractStringRecordValues(
      read("components/ShopRedirectOverlay.tsx"),
      "FAILURE_DISCLOSURE",
    );

    // One sentence per MintFailureKind. Pinning the count keeps a future
    // variant from being added with English-only copy: the record is the
    // union's exhaustiveness site, so tsc forces the entry to exist and this
    // forces it into the catalogs.
    expect(disclosures).toHaveLength(5);
    expect(
      disclosures.some((sentence) => /Terms of Service/.test(sentence)),
    ).toBe(true);
    expectAllTranslatedToThai(disclosures);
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
    const s = readCustomerShopDetailSources(resolve(__dirname, "../.."));
    for (const needle of [
      'tc("Cashback up to")',
      'tc("Extra Cashback")',
      'tc("Cashback starting from")',
      'tc("up to")',
      'tc("NOTE")',
      'tc("Cashback Tracking Period")',
      'tc("Upsized")',
      'tc("Now to {date}"',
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

  /*
   * #1398 — the interstitial's loading branch and its two a11y labels were the
   * last bare English literals in the file, so a Thai member read English while
   * the link minted and Thai only once it failed.
   *
   * Asserted as wraps, not as catalog values: unwrapping a literal deletes it
   * from every value-based sweep at the same time, so the catalog-side check
   * would keep passing while the render site went back to English.
   */
  it("the shop redirect interstitial wraps its loading copy and a11y labels", () => {
    const s = read("components/ShopRedirectOverlay.tsx");

    // Regex, not toContain: prettier wraps a long tc() call across lines, so a
    // literal substring would pin formatting rather than the wrap itself.
    expect(s).toMatch(/tc\(\s*"Moving to \{brand\} \. \. \."/);
    expect(s).toMatch(/tc\(\s*"Moving to \{brand\}"/);
    expect(s).toMatch(/tc\(\s*"\{brand\} logo"/);
    expect(s).toMatch(
      /tc\(\s*"Securing your cashback tracking link\. Please keep this page open\."/,
    );
    // The template literals these replaced never reach a catalog.
    expect(s).not.toContain("`Moving to ${brand}`");
    expect(s).not.toContain("`${brand} logo`");
  });

  it("BrandCard wraps the coupon chip and directories dropped the dead search pill", () => {
    expect(read("components/BrandCard.tsx")).toMatch(/tc\((props\.label|label)\)/);
    // The decorative (non-interactive) sticky search pill was removed from the
    // discovery directories; nothing should reference its placeholder anymore.
    expect(read("screens/discovery/CustomerBrandDirectoryScreen.tsx")).not.toContain(
      "tc(webHomeSearchPlaceholder)",
    );
  });
});
