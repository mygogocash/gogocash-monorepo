import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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

  it("cookie banner accept > grants marketing_analytics with product analytics", () => {
    const banner = readMobileFile(
      "src/components/CustomerCookieConsentBanner.tsx",
    );
    expect(banner).toContain('purposeCode: "marketing_analytics"');
    expect(banner).toContain("marketing_analytics: true");
  });
});
