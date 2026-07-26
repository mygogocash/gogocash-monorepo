import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

import {
  getGlobalSuperProperties,
  registerAnalyticsAdapter,
  trackClientEvent,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

describe("Analytics Event Bus (bus.ts)", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
  });

  it("getGlobalSuperProperties > includes essential super properties", () => {
    const superProps = getGlobalSuperProperties("authenticated");
    expect(superProps.platform).toBeDefined();
    expect(superProps.app_version).toBeDefined();
    expect(superProps.session_id).toMatch(/^s_/);
    expect(superProps.login_state).toBe("authenticated");
    expect(superProps.schema_version).toBe(1);
  });

  it("trackClientEvent > given consent granted > routes event to registered adapters based on policy", async () => {
    // GA/Ads sit behind `marketing_analytics` (see DESTINATION_CONSENT_PURPOSE), so
    // routing to them requires that purpose in addition to product analytics.
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: true,
    });

    const capturedPH: Array<{ event: string; props: Record<string, unknown> }> =
      [];
    const capturedGA: Array<{ event: string; props: Record<string, unknown> }> =
      [];

    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedPH.push({ event, props });
      },
    });

    registerAnalyticsAdapter({
      name: "GA",
      track: (event, props) => {
        capturedGA.push({ event, props });
      },
    });

    // complete_registration is routed to PH, GA, Ads
    trackClientEvent("complete_registration", { auth_provider: "google" });

    expect(capturedPH.length).toBe(1);
    expect(capturedPH[0].event).toBe("complete_registration");
    expect(capturedPH[0].props.auth_provider).toBe("google");
    expect(capturedPH[0].props.session_id).toBeDefined();

    expect(capturedGA.length).toBe(1);
    expect(capturedGA[0].event).toBe("complete_registration");
  });

  it("trackClientEvent > given NO product_analytics consent > drops non-essential events", async () => {
    await writeGranularConsent({ product_analytics: false });

    const capturedPH: Array<{ event: string; props: Record<string, unknown> }> =
      [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedPH.push({ event, props });
      },
    });

    trackClientEvent("page_view", { page_type: "home", page_path: "/" });
    expect(capturedPH.length).toBe(0);
  });

  it("trackClientEvent > given adapter throws > isolates error and continues other adapters", async () => {
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: true,
    });

    const capturedGA: Array<{ event: string; props: Record<string, unknown> }> =
      [];

    registerAnalyticsAdapter({
      name: "PH",
      track: () => {
        throw new Error("PostHog network crash");
      },
    });

    registerAnalyticsAdapter({
      name: "GA",
      track: (event, props) => {
        capturedGA.push({ event, props });
      },
    });

    expect(() => {
      trackClientEvent("complete_registration", { auth_provider: "phone" });
    }).not.toThrow();

    expect(capturedGA.length).toBe(1);
  });
});
