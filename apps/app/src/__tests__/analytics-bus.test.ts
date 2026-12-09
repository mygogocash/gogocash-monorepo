import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  _resetAnalyticsAmbientForTesting,
  _resetAnalyticsIdentityForTesting,
  getGlobalSuperProperties,
  identifyClientUser,
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  setAnalyticsLocale,
  setAnalyticsLoginState,
  startShoppingJourney,
  touchAnalyticsSession,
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
    _resetAnalyticsAmbientForTesting();
    _resetAnalyticsIdentityForTesting();
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("getGlobalSuperProperties > includes essential super properties", () => {
    const superProps = getGlobalSuperProperties("authenticated");
    expect(superProps.platform).toBeDefined();
    expect(superProps.app_version).toBeDefined();
    expect(superProps.session_id).toMatch(/^s_/);
    expect(superProps.login_state).toBe("authenticated");
    expect(superProps.schema_version).toBe(1);
  });

  it("getGlobalSuperProperties > analytics_session_id aliases session_id (same value)", () => {
    const superProps = getGlobalSuperProperties("authenticated");
    expect(superProps.analytics_session_id).toBe(superProps.session_id);
  });

  it("getGlobalSuperProperties > uses ambient locale (not hardcoded en)", () => {
    setAnalyticsLocale("th");
    expect(getGlobalSuperProperties().locale).toBe("th");
  });

  it("getGlobalSuperProperties > uses ambient login_state by default", () => {
    setAnalyticsLoginState("authenticated");
    expect(getGlobalSuperProperties().login_state).toBe("authenticated");
  });

  it("getGlobalSuperProperties > given beta hosts > reports env production (not staging)", () => {
    vi.stubEnv("EXPO_PUBLIC_APP_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-beta.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://beta.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    expect(getGlobalSuperProperties().env).toBe("production");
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

  it("trackClientEvent > given NO product_analytics > still routes legitimate-interest consent events (D15)", async () => {
    await writeGranularConsent({ product_analytics: false });

    const capturedPH: Array<{ event: string; props: Record<string, unknown> }> =
      [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedPH.push({ event, props });
      },
    });

    trackClientEvent("consent_banner_shown", { platform: "web" });
    trackClientEvent("consent_granted", {
      purposes: ["essential"],
      method: "banner_accept",
      consent_id: "install-1",
      cross_border_ack: true,
    });

    expect(capturedPH.map((c) => c.event)).toEqual([
      "consent_banner_shown",
      "consent_granted",
    ]);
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

  it("registerAnalyticsAdapter > given account changed while adapter absent > syncs only the current identity", () => {
    identifyClientUser("user-a", { region: "TH" });
    identifyClientUser("user-b", { region: "SG" });

    const identify = vi.fn();
    registerAnalyticsAdapter({
      name: "GA",
      track: vi.fn(),
      identify,
    });

    expect(identify).toHaveBeenCalledTimes(1);
    expect(identify).toHaveBeenCalledWith("user-b", { region: "SG" });
  });

  it("trackClientEvent > given lifecycle=planned event > no-ops instead of calling adapters (PH-1.2)", async () => {
    await writeGranularConsent({ product_analytics: true });

    const capturedPH: Array<{ event: string; props: Record<string, unknown> }> =
      [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedPH.push({ event, props });
      },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // subscription_started has no producer wired yet — lifecycle="planned".
    trackClientEvent("subscription_started", {
      plan_id: "pro",
      price_band: "100-500",
    });
    expect(capturedPH.length).toBe(0);
    warn.mockRestore();
  });

  it("trackClientEvent > given a client-side emit of a source=server event > no-ops instead of calling adapters (PH-1.2)", async () => {
    await writeGranularConsent({ product_analytics: true });

    const capturedPH: Array<{ event: string; props: Record<string, unknown> }> =
      [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedPH.push({ event, props });
      },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // points_granted is lifecycle=active but source="server" with no client producer.
    trackClientEvent("points_granted", { points: 10, reason: "quest" });
    expect(capturedPH.length).toBe(0);
    warn.mockRestore();
  });

  describe("touchAnalyticsSession (30-minute idle rotation)", () => {
    it("does not rotate the session on the first call (no prior activity)", () => {
      resetAnalyticsSessionId();
      const before = getGlobalSuperProperties().session_id;
      touchAnalyticsSession(1_000);
      const after = getGlobalSuperProperties().session_id;
      expect(after).toBe(before);
    });

    it("does not rotate when idle time is under 30 minutes", () => {
      resetAnalyticsSessionId();
      touchAnalyticsSession(0);
      const before = getGlobalSuperProperties().session_id;
      touchAnalyticsSession(29 * 60 * 1000);
      const after = getGlobalSuperProperties().session_id;
      expect(after).toBe(before);
    });

    it("rotates the session once idle exceeds 30 minutes", () => {
      resetAnalyticsSessionId();
      touchAnalyticsSession(0);
      const before = getGlobalSuperProperties().session_id;
      touchAnalyticsSession(31 * 60 * 1000);
      const after = getGlobalSuperProperties().session_id;
      expect(after).not.toBe(before);
    });
  });

  it("mints session_id and journey_id using CSPRNG entropy without calling Math.random (#204, #205)", () => {
    const mathRandomSpy = vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("Math.random must not be called for analytics IDs");
    });
    try {
      resetAnalyticsSessionId();
      const firstSession = getGlobalSuperProperties().session_id;
      resetAnalyticsSessionId();
      const secondSession = getGlobalSuperProperties().session_id;
      const firstJourney = startShoppingJourney();
      const secondJourney = startShoppingJourney();

      expect(firstSession).toMatch(/^s_[a-z0-9]+_[0-9a-f]{32}$/);
      expect(secondSession).toMatch(/^s_[a-z0-9]+_[0-9a-f]{32}$/);
      expect(secondSession).not.toBe(firstSession);
      expect(firstJourney).toMatch(/^j_[a-z0-9]+_[0-9a-f]{32}$/);
      expect(secondJourney).toMatch(/^j_[a-z0-9]+_[0-9a-f]{32}$/);
      expect(secondJourney).not.toBe(firstJourney);
      expect(mathRandomSpy).not.toHaveBeenCalled();
    } finally {
      mathRandomSpy.mockRestore();
    }
  });
});
