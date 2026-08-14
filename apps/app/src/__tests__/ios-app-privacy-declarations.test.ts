import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/**
 * ASC App Privacy / declarations must match the shipped store binary.
 * Mirrors the Play paste-kit contract (#1124) for iOS.
 */
describe("iOS App Privacy declarations kit (#1124)", () => {
  const eas = JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
  ) as {
    build: Record<string, { env?: Record<string, string>; extends?: string }>;
  };
  const appPrivacy = fs.readFileSync(
    path.join(mobileRoot, "store/ios/APP_PRIVACY.md"),
    "utf8",
  );
  const declarations = fs.readFileSync(
    path.join(mobileRoot, "store/ios/DECLARATIONS.md"),
    "utf8",
  );
  const listing = fs.readFileSync(
    path.join(mobileRoot, "store/ios/LISTING.md"),
    "utf8",
  );
  const appConfig = fs.readFileSync(
    path.join(mobileRoot, "app.config.js"),
    "utf8",
  );

  it("store kit > given production store profiles > then App Privacy denies GoGoTrack and Sentry", () => {
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(eas.build.production.env?.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");

    expect(appPrivacy).toMatch(/GoGoTrack.*(?:off|disabled|not)/i);
    expect(appPrivacy).toMatch(/Sentry.*(?:not|disabled|no)/i);
    expect(appPrivacy).toMatch(/PostHog/);
    expect(appPrivacy).toContain("https://app.gogocash.co/account-deletion");
    expect(appPrivacy).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given ASC declarations > then export compliance and reviewer path are documented", () => {
    expect(appConfig).toMatch(/ITSAppUsesNonExemptEncryption:\s*false/);
    expect(declarations).toMatch(/ITSAppUsesNonExemptEncryption/);
    expect(declarations).toMatch(/PromptPay|bank/i);
    expect(declarations).toMatch(/App Review|reviewer/i);
    expect(declarations).toContain("https://app.gogocash.co/account-deletion");
    expect(declarations).toMatch(/GoGoPass.*(?:off|disabled|not)/i);
    expect(declarations).toMatch(/Team ID|fail-closed|details:\s*\[\]/i);
    expect(declarations).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given no tracking > then the binary declares no ATT and no cookie prompt", () => {
    // App Review 5.1.2(i), submission 64251591-0394-46a3-a9d5-10d3111b83bd
    // (2026-08-13). Apple read the native consent prompt's cookie wording as a
    // tracking consent and asked for App Tracking Transparency. We answered with
    // Apple's first remediation option — the app does not track, so the wording
    // was corrected rather than ATT added — and told App Review exactly that.
    //
    // This is the CI guard behind that reply. "We do not track" stops being a
    // claim in an email and becomes an invariant: the day someone adds an
    // advertising or attribution SDK, this fails and the ASC privacy answer
    // ("Do you use data for tracking? -> No") must be revisited first.
    const pkg = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const dependencies = Object.keys(pkg.dependencies ?? {});

    expect(dependencies).not.toContain("expo-tracking-transparency");
    expect(dependencies).not.toContain("react-native-tracking-transparency");
    expect(appConfig).not.toMatch(/NSUserTrackingUsageDescription/);
    expect(appConfig).not.toMatch(/NSPrivacyTrackingDomains/);
    expect(appConfig).not.toMatch(/SKAdNetworkItems/);
    // The declaration the reply rests on must stay "No".
    expect(appPrivacy).toMatch(/tracking[^\n]*\bNo\b/i);

    // The prompt itself: native copy is resolved per platform and must never
    // speak of cookies again. Values live in consent-banner-copy.test.ts; this
    // asserts the seam exists so the web copy cannot leak back into the binary.
    const banner = fs.readFileSync(
      path.join(mobileRoot, "src/components/CustomerCookieConsentBanner.tsx"),
      "utf8",
    );
    expect(banner).toMatch(/resolveConsentBannerCopy\(Platform\.OS\)/);
    expect(banner).not.toMatch(/tc\(webCookieConsentBanner\.(title|allow)\)/);
  });

  it("store kit > given phone-only listing > then tablet is not claimed", () => {
    expect(appConfig).toMatch(/supportsTablet:\s*false/);
    expect(listing).toMatch(/phone-only|supportsTablet:\s*false/i);
    expect(listing).toContain("https://gogocash.co/privacy-notice");
    expect(listing).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });
});
