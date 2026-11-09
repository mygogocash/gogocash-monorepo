import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { resolveBannerAcceptGrants } from "@mobile/pdpa/consentBannerCopy";

const mobileRoot = path.resolve(__dirname, "../..");

function readMobileFile(relativePath: string): string {
  return readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("GA4 client restore wiring", () => {
  it("AppProviders > registers GA adapter when marketing_analytics granted", () => {
    const appProviders = readMobileFile("src/providers/AppProviders.tsx");
    expect(appProviders).toContain("createGA4Adapter");
    expect(appProviders).toContain("ensureGtagLoaded");
    expect(appProviders).toContain("updateGtagAnalyticsConsent");
    expect(appProviders).toContain("configureGtagMeasurement");
    expect(appProviders).toContain("if (!appReady)");
    expect(appProviders).toContain("consent.marketing_analytics");
    expect(appProviders).toContain("gaMeasurementId");
    expect(appProviders).toContain('unregisterAnalyticsAdapter("GA")');
  });

  it("mobile env > exposes EXPO_PUBLIC_GA4_MEASUREMENT_ID", () => {
    const env = readMobileFile("src/config/env.ts");
    const example = readMobileFile(".env.example");
    const dockerfile = readMobileFile("Dockerfile.web.railway");
    expect(env).toContain("gaMeasurementId");
    expect(env).toContain("EXPO_PUBLIC_GA4_MEASUREMENT_ID");
    expect(example).toContain("EXPO_PUBLIC_GA4_MEASUREMENT_ID=");
    expect(dockerfile).toMatch(/ARG EXPO_PUBLIC_GA4_MEASUREMENT_ID/);
    expect(dockerfile).toMatch(
      /EXPO_PUBLIC_GA4_MEASUREMENT_ID=\$EXPO_PUBLIC_GA4_MEASUREMENT_ID/,
    );
  });

  it("cookie banner accept > grants marketing_analytics on web, where GA actually loads", () => {
    const banner = readMobileFile(
      "src/components/CustomerCookieConsentBanner.tsx",
    );
    // The record logic moved out of the banner into the shared consent-choice
    // module, which the web banner and the native alert both call (#5116
    // follow-up). The purpose row and the platform-resolved grant live there now.
    const choice = readMobileFile("src/pdpa/consentChoice.ts");
    expect(banner).toContain('recordConsentChoice(Platform.OS, "accept")');
    expect(choice).toContain('purposeCode: "marketing_analytics"');
    // The grant is platform-resolved since App Review 5.1.2(i) (2026-08-13):
    // gtag needs a DOM, so on native the marketing grant has no destination and
    // recording it would contradict the "we do not track" reply to Apple. The
    // literal `marketing_analytics: true` moved into pdpa/consentBannerCopy.ts —
    // assert the wiring here and the value behaviourally below.
    expect(choice).toContain("resolveBannerAcceptGrants(platformOS)");
    expect(resolveBannerAcceptGrants("web").marketing_analytics).toBe(true);
    expect(resolveBannerAcceptGrants("ios").marketing_analytics).toBe(false);
  });
});
