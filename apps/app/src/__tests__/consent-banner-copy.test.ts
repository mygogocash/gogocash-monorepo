import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  iosConsentBanner,
  nativeConsentBanner,
  resolveBannerAcceptGrants,
  resolveConsentBannerCopy,
  resolveConsentPolicyHref,
  resolvePrivacyCenterAcceptAllGrants,
  resolvePrivacyCenterHeroHint,
  resolvePrivacyCenterPurposes,
} from "@mobile/pdpa/consentBannerCopy";
import {
  webCookieConsentBanner,
  webPrivacyCenterPage,
} from "@mobile/design/webDesignParity";

/**
 * App Review rejected iOS submission 64251591-0394-46a3-a9d5-10d3111b83bd on
 * 2026-08-13 under Guideline 5.1.2(i): the native consent prompt used the
 * website's cookie wording, so the reviewer read it as a tracking consent and
 * asked for App Tracking Transparency. The iOS binary has no WebView and sets no
 * cookies; the wording was the whole defect.
 *
 * These are the assertions that keep it fixed. The cookie-free sweep is the one
 * that encodes Apple's remediation directly — it fails the moment any native
 * string says "cookie" again.
 */
const NATIVE_PLATFORMS = ["ios", "android"] as const;

describe("consent banner copy", () => {
  it("web keeps the exact shared web copy object", () => {
    // Identity, not deep equality: the web surface must read the very object the
    // parity suites and the Playwright lane assert against, so this change can
    // never drift web copy by accident.
    expect(resolveConsentBannerCopy("web")).toBe(webCookieConsentBanner);
  });

  for (const platform of NATIVE_PLATFORMS) {
    it(`${platform} says nothing about cookies`, () => {
      const copy = resolveConsentBannerCopy(platform);
      expect(copy).toBe(
        platform === "ios" ? iosConsentBanner : nativeConsentBanner,
      );
      for (const [field, value] of Object.entries(copy)) {
        expect(
          value,
          `${field} still mentions cookies on ${platform}`,
        ).not.toMatch(/cookie/i);
      }
    });
  }

  it("android states the no-tracking denial Apple asked for, without a link", () => {
    expect(nativeConsentBanner.bodyPart1).toContain(
      "does not track you across other companies' apps or websites",
    );
    expect(nativeConsentBanner.bodyPart1).toContain("data brokers");
  });

  it("ios does not claim no-tracking and does not preview ATT on first launch", () => {
    expect(iosConsentBanner.bodyPart1).not.toMatch(/does not track/i);
    expect(iosConsentBanner.bodyPart1).not.toMatch(/AdMob|advertising identifier|system prompt/i);
    expect(iosConsentBanner.bodyPart1).toContain("data brokers");
    expect(translateCopy(iosConsentBanner.bodyPart1, "th")).not.toBe(
      iosConsentBanner.bodyPart1,
    );
    expect(translateCopy(iosConsentBanner.bodyPart1, "vi")).not.toBe(
      iosConsentBanner.bodyPart1,
    );
  });

  it("native withholds the marketing grant the affirmative button cannot honour", () => {
    // marketing_analytics maps to the GA destination, and gtag needs a DOM, so
    // on native the grant has nothing to feed. Recording it anyway would
    // undercut the "we do not track" reply to App Review.
    expect(resolveBannerAcceptGrants("ios")).toEqual({
      product_analytics: true,
      marketing_analytics: false,
    });
    expect(resolveBannerAcceptGrants("android").marketing_analytics).toBe(false);
    expect(resolveBannerAcceptGrants("web")).toEqual({
      product_analytics: true,
      marketing_analytics: true,
    });
  });

  it("#1877 > the banner's inline policy link targets the in-app Cookies Notice on web only", () => {
    // The web sentence promises "the cookies we use", so the link owes the
    // member the Cookies Notice document at /legal/cookie-notice — this is the
    // assertion that it can never quietly revert to the Privacy Notice. Native
    // sets no cookies (App Review 5.1.2(i)) and deliberately keeps the Privacy
    // Notice target, matching its cookie-free copy.
    expect(resolveConsentPolicyHref("web")).toBe("/legal/cookie-notice");
    expect(resolveConsentPolicyHref("ios")).toBe("/privacy-notice");
    expect(resolveConsentPolicyHref("android")).toBe("/privacy-notice");
  });

  it("web privacy center keeps every optional purpose row", () => {
    expect(resolvePrivacyCenterPurposes("web")).toBe(
      webPrivacyCenterPage.optionalPurposes,
    );
  });

  for (const platform of NATIVE_PLATFORMS) {
    it(`${platform} privacy center shows only rows that do something, and none mention cookies`, () => {
      const purposes = resolvePrivacyCenterPurposes(platform);
      expect(purposes.map((purpose) => purpose.id)).toEqual(["analytics"]);
      for (const purpose of purposes) {
        expect(purpose.title).not.toMatch(/cookie/i);
        expect(purpose.description).not.toMatch(/cookie/i);
      }
      expect(resolvePrivacyCenterHeroHint(platform)).not.toMatch(/cookie/i);
    });
  }

  it("the hidden marketing row is exactly the one carrying the rejected phrase", () => {
    // Guards the reason the row is hidden rather than reworded: if this phrase
    // ever leaves the web copy, revisit whether native still needs to hide it.
    const marketing = webPrivacyCenterPage.optionalPurposes.find(
      (purpose) => purpose.id === "marketing",
    );
    expect(marketing?.description).toMatch(/advertising measurement cookies/i);
    expect(
      resolvePrivacyCenterPurposes("ios").some(
        (purpose) => purpose.id === "marketing",
      ),
    ).toBe(false);
  });

  it("accept-all only grants purposes the platform actually shows", () => {
    // A hidden toggle must never be switched on by a button nobody can audit.
    expect(resolvePrivacyCenterAcceptAllGrants("ios")).toEqual({
      product_analytics: true,
      marketing_analytics: false,
      session_replay: false,
    });
    expect(resolvePrivacyCenterAcceptAllGrants("web")).toEqual({
      product_analytics: true,
      marketing_analytics: true,
      session_replay: true,
    });

    const shownOnNative = new Set<string>(
      resolvePrivacyCenterPurposes("ios").map((purpose) => purpose.purposeCode),
    );
    const granted = Object.entries(resolvePrivacyCenterAcceptAllGrants("ios"))
      .filter(([, value]) => value)
      .map(([code]) => code);
    for (const code of granted) {
      expect(shownOnNative.has(code)).toBe(true);
    }
  });

  it("native copy covers every field the web copy defines", () => {
    const copyFields = Object.keys(nativeConsentBanner);
    for (const field of copyFields) {
      expect(webCookieConsentBanner).toHaveProperty(field);
      expect(
        nativeConsentBanner[field as keyof typeof nativeConsentBanner],
      ).not.toBe("");
    }
    // Storage keys and event names are not copy and must stay on the web object.
    expect(copyFields).not.toContain("dismissedStorageKey");
  });
});
