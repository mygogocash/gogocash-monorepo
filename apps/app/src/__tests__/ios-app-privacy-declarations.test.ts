import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  bundledGoogleMobileAdsSdkVersion,
  googleMobileAdsSdkOverrides,
} from "../test-support/googleMobileAdsSdk";
import { STORE_GOTOTRACK_FLAG } from "../test-support/gototrackStorePosture";

/** Compare two x.y.z versions: negative, zero or positive, like a sort. */
function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** One `- ` bullet of a markdown list, its wrapped lines joined by spaces. */
function bulletStartingWith(markdown: string, prefix: string): string {
  const start = markdown.indexOf(`\n- ${prefix}`);
  if (start < 0) return "";
  const rest = markdown.slice(start + 1);
  const ends = [rest.indexOf("\n- "), rest.indexOf("\n\n")].filter(
    (index) => index >= 0,
  );
  return rest
    .slice(0, ends.length > 0 ? Math.min(...ends) : undefined)
    .replace(/\s+/g, " ");
}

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
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_REWARDED_ADS).toBe("1");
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

  it("store kit > given AdMob on iOS > then ATT, SKAdNetwork, and tracking Yes are declared", () => {
    // 1.0.8 reverses Path B (#2363). The 2026-08-13 5.1.2(i) cookie wording
    // still must not return; ATT is now present because the ads SDK is.
    const pkg = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      expo?: { autolinking?: { ios?: { exclude?: string[] } } };
    };
    const dependencies = Object.keys(pkg.dependencies ?? {});

    expect(dependencies).toContain("expo-tracking-transparency");
    expect(dependencies).toContain("react-native-google-mobile-ads");
    expect(pkg.expo?.autolinking?.ios?.exclude ?? []).not.toContain(
      "react-native-google-mobile-ads",
    );
    expect(appConfig).toMatch(/NSPrivacyTracking:\s*true/);
    expect(appConfig).toMatch(/NSPrivacyTrackingDomains/);
    expect(appConfig).toMatch(/NSPrivacyCollectedDataTypeAdvertisingData/);
    expect(appConfig).toContain("./plugins/withRewardedAdsIos");
    expect(appPrivacy).toMatch(/Advertising Data/);
    expect(appPrivacy).toMatch(/use data for tracking\?[\s\S]{0,80}\bYes\b/i);

    const banner = fs.readFileSync(
      path.join(mobileRoot, "src/components/CustomerCookieConsentBanner.tsx"),
      "utf8",
    );
    expect(banner).toMatch(/resolveConsentBannerCopy\(Platform\.OS\)/);
    expect(banner).not.toMatch(/tc\(webCookieConsentBanner\.(title|allow)\)/);
  });

  it("store kit > given the Google ad SDK on iOS > then Coarse Location, Crash Data and Performance Data are declared, and Product Interaction carries Third-Party Advertising (#4009)", () => {
    // Google's iOS disclosure for the Mobile Ads SDK lists the IP address
    // (general location), crash logs, performance data, device ID, advertising
    // data and product interactions such as taps and video views.
    const labelStart = appPrivacy.indexOf("## Privacy nutrition labels");
    const notCollectedStart = appPrivacy.indexOf(
      "### Not collected in this store binary",
    );
    expect(labelStart).toBeGreaterThanOrEqual(0);
    expect(notCollectedStart).toBeGreaterThan(labelStart);

    const rows = appPrivacy
      .slice(labelStart, notCollectedStart)
      .split("\n")
      .filter((line) => line.startsWith("|") && !line.startsWith("| ---"))
      .map((line) =>
        line
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim()),
      )
      .map(([types = "", purposes = ""]) => ({
        types: types.split(",").map((type) => type.trim()),
        purposes,
      }));
    const declared = (type: string) => {
      const row = rows.find((candidate) => candidate.types.includes(type));
      expect(row, `${type} is declared in the nutrition label`).toBeDefined();
      return row?.purposes ?? "";
    };

    expect(declared("Coarse Location")).toMatch(/Third-Party Advertising/);
    expect(declared("Product Interaction")).toMatch(/Third-Party Advertising/);
    expect(declared("Performance Data")).toMatch(/Third-Party Advertising/);
    expect(declared("Crash Data")).not.toBe("");
    expect(declared("Device ID")).toMatch(/Third-Party Advertising/);
    expect(declared("Advertising Data")).toMatch(/Third-Party Advertising/);
    expect(appPrivacy).toMatch(
      /Diagnostic and identifier sources:[^\n]*Google Mobile Ads/,
    );

    // Nothing the ad SDK collects may still be listed as not collected.
    const rest = appPrivacy.slice(notCollectedStart + 1);
    const end = rest.indexOf("\n---");
    const notCollected = end >= 0 ? rest.slice(0, end) : rest;
    const notCollectedItems = notCollected
      .split("\n")
      .filter((line) => line.startsWith("- "));
    expect(notCollectedItems.length).toBeGreaterThan(0);
    for (const type of [
      "Coarse Location",
      "Crash Data",
      "Performance Data",
      "Product Interaction",
      "Device ID",
      "Advertising Data",
    ]) {
      for (const item of notCollectedItems) {
        expect(item, `${type} is listed as not collected`).not.toContain(type);
      }
    }
  });

  it("store kit > given the Google ad SDK on iOS > then an evidence line names Google's iOS disclosure, the version it was read for and the SDK version the IPA ships (#4009)", () => {
    // Google's iOS page covers only the latest SDK, which can be newer than
    // the one in the IPA. The line records both, so bumping the dependency
    // fails here until someone re-reads the disclosure for the shipped version.
    const evidence = bulletStartingWith(
      appPrivacy,
      "Google Mobile Ads evidence:",
    );
    expect(evidence, "an evidence line for Google Mobile Ads").not.toBe("");
    expect(evidence).toContain(
      "https://developers.google.com/admob/ios/privacy/data-disclosure",
    );
    expect(evidence).toMatch(/read for \d+\.\d+\.\d+ on \d{4}-\d{2}-\d{2}/);
    const shipped = bundledGoogleMobileAdsSdkVersion(mobileRoot, "ios");
    expect(evidence).toContain(`the IPA ships ${shipped}`);
    expect(evidence).toContain("sdkVersions.ios.googleMobileAds");
  });

  it("store kit > given the Google ad SDK on iOS > then nothing in the app pins another ads SDK, so the evidence line names the version the IPA links (#4009)", () => {
    // RNGoogleMobileAds.podspec reads sdkVersions.ios.googleMobileAds unless
    // the Podfile sets $RNGoogleMobileAdsSDKVersion, and a direct
    // Google-Mobile-Ads-SDK pod would replace it too.
    expect(googleMobileAdsSdkOverrides(mobileRoot)).toEqual([]);
  });

  it("store kit > given the ATT answer event (#4009) > then the kit names the first app version that sends it, never a 1.0.12 or older binary", () => {
    // runtimeVersion follows appVersion. The event's JS merged while main was
    // at 1.0.13 (#5161), so an OTA cannot bring it to a 1.0.12 iPhone, and the
    // first data comes from the first 1.0.13 binary (#5665 review round 2, M1).
    // If the change is ever cherry-picked onto a 1.0.12 OTA lane, update the
    // kit's version and this floor in the same change.
    expect(appConfig).toContain('policy: "appVersion"');
    const appVersion = /version: "(\d+\.\d+\.\d+)"/.exec(appConfig)?.[1];
    expect(appVersion, "app.config.js version").toBeDefined();
    const flat = appPrivacy.replace(/\s+/g, " ");
    const firstVersion =
      /From (\d+\.\d+\.\d+), the first Watch tap in each app session also records the answer \(#4009\)/.exec(
        flat,
      )?.[1];
    expect(
      firstVersion,
      "the ATT section names the first version that records the answer",
    ).toBeDefined();
    expect(
      compareVersions(firstVersion ?? "0.0.0", "1.0.12"),
      `${firstVersion} binaries run JS without the event`,
    ).toBeGreaterThan(0);
    expect(
      compareVersions(firstVersion ?? "0.0.0", appVersion ?? "0.0.0"),
      `the kit names ${firstVersion}, newer than app.config.js ${appVersion}`,
    ).toBeLessThanOrEqual(0);
    expect(flat).toMatch(/1\.0\.12 and older binaries never send it/);
  });

  it("store kit > given 16 Aug 2026 2.1(a) rejection > then review notes teach the checkbox email path", () => {
    // Submission 64251591-0394-46a3-a9d5-10d3111b83bd, resubmit of 0.7.0 (20).
    // Apple's screenshot is the email form with both legal boxes unchecked and
    // Sign in disabled. Notes that still tell the reviewer to tap Apple/Google
    // on THIS binary send them into a wall — that IPA hides third-party social
    // (4.8 rail). A later IPA with Sign in with Apple has its own section.
    expect(declarations).toMatch(/Guideline 2\.1/);
    expect(declarations).toMatch(/tick BOTH checkboxes/i);
    expect(declarations).toMatch(/Privacy Notice and Terms of Service/);
    expect(declarations).toMatch(/Age 20/);
    expect(declarations).toMatch(/0\.7\.0 \(20\)/);
    expect(declarations).toMatch(
      /Third-party social login is not offered on this iOS build/i,
    );
    expect(declarations).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given 16 Aug 2026 4.1(b) rejection > then the ownership reply is paste-ready", () => {
    expect(declarations).toMatch(/Guideline 4\.1/);
    expect(declarations).toMatch(/Bundle ID: co\.gogocash\.app/);
    expect(declarations).toContain("https://gogocash.co");
    expect(declarations).toMatch(/not impersonating/i);
    expect(declarations).toMatch(/Resolution Center/i);
    expect(declarations).not.toMatch(/password\s*[:=]\s*\S+/i);
  });

  it("store kit > given phone-only listing > then tablet is not claimed", () => {
    expect(appConfig).toMatch(/supportsTablet:\s*false/);
    expect(listing).toMatch(/phone-only|supportsTablet:\s*false/i);
    expect(listing).toContain("https://gogocash.co/privacy-notice");
    expect(listing).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given listing identity > then the store name is GoGoCash: Cashback Shopping and the subtitle leads with Cashback", () => {
    expect(listing).toMatch(
      /\*\*Name \(≤30\):\*\* GoGoCash: Cashback Shopping\n/,
    );
    expect(listing).toMatch(
      /\*\*Subtitle \(≤30\):\*\* Cashback on Shop & Travel\n/,
    );
  });
});
