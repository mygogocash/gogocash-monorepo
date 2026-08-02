import { createElement } from "react";
import { render } from "@testing-library/react";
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
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import type { MobileSession } from "@mobile/auth/session";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";

// Behavioral render coverage for the client identity bridge. The bridge must
// call adapter.identify(user._id, safeProps) once a session becomes
// authenticated (so client + server events stitch onto the same person) and
// adapter.reset() on sign-out. D2: identify/reset go through the bus.

const identify = vi.fn();
const reset = vi.fn();
const capture = vi.fn();
let identityActions: string[] = [];

let currentSession: MobileSession | null = null;
let mockConsent: GranularConsent = {
  essential: true,
  product_analytics: true,
  session_replay: false,
  marketing_analytics: false,
};

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => currentSession,
}));

vi.mock("@mobile/pdpa/consentStore", () => ({
  useConsentStore: () => ({
    consent: mockConsent,
    updateConsent: vi.fn(),
  }),
}));

async function loadBridge() {
  const mod = await import("@mobile/analytics/AnalyticsIdentityBridge");
  return mod.AnalyticsIdentityBridge;
}

const authedSession: MobileSession = {
  access_token: "jwt-token",
  _id: "65f0c0ffee1234567890abcd", // Mongo user._id — matches the server distinct_id
  region: "TH",
  auth_flow: "login",
  provider: "firebase",
};

describe("AnalyticsIdentityBridge (render)", () => {
  beforeEach(() => {
    identify.mockClear();
    reset.mockClear();
    capture.mockClear();
    _resetAnalyticsAmbientForTesting();
    _resetAnalyticsIdentityForTesting();
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capture(event, props);
      },
      identify: (id, traits) => {
        identityActions.push(`identify:${id}`);
        identify(id, traits);
      },
      reset: () => {
        identityActions.push("reset");
        reset();
      },
    });
    currentSession = null;
    identityActions = [];
    mockConsent = {
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    };
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    currentSession = null;
  });

  it("mounts null and renders nothing", async () => {
    const AnalyticsIdentityBridge = await loadBridge();
    const { container, unmount } = render(createElement(AnalyticsIdentityBridge));
    expect(container.textContent).toBe("");
    unmount();
  });

  it("calls identify with the backend user._id and PDPA-safe person props when authenticated", async () => {
    currentSession = authedSession;
    const AnalyticsIdentityBridge = await loadBridge();
    const { unmount } = render(createElement(AnalyticsIdentityBridge));

    expect(identify).toHaveBeenCalledTimes(1);
    expect(identify).toHaveBeenCalledWith("65f0c0ffee1234567890abcd", {
      region: "TH",
      locale: "en",
      login_state: "authenticated",
      platform: "mobile",
      auth_flow: "login",
    });
    // Never leak PII into person props.
    const props = identify.mock.calls[0][1] as Record<string, unknown>;
    expect(props).not.toHaveProperty("email");
    expect(props).not.toHaveProperty("phone");
    expect(props).not.toHaveProperty("mobile");
    expect(props).not.toHaveProperty("username");
    unmount();
  });

  it("does NOT identify when authenticated without a backend _id (demo/dev token)", async () => {
    currentSession = { access_token: "demo-token", auth_flow: "phone", provider: "firebase" };
    const AnalyticsIdentityBridge = await loadBridge();
    const { unmount } = render(createElement(AnalyticsIdentityBridge));
    expect(identify).not.toHaveBeenCalled();
    unmount();
  });

  it("calls reset when the session clears after having identified (logout)", async () => {
    currentSession = authedSession;
    const AnalyticsIdentityBridge = await loadBridge();
    const { rerender, unmount } = render(createElement(AnalyticsIdentityBridge));
    expect(identify).toHaveBeenCalledTimes(1);

    // Simulate logout: session snapshot clears, component re-renders.
    currentSession = null;
    rerender(createElement(AnalyticsIdentityBridge));

    expect(reset).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("resets A before identifying B on a direct authenticated account replacement", async () => {
    currentSession = { ...authedSession, _id: "account-a" };
    const AnalyticsIdentityBridge = await loadBridge();
    const { rerender, unmount } = render(createElement(AnalyticsIdentityBridge));

    currentSession = {
      ...authedSession,
      access_token: "account-b-token",
      _id: "account-b",
      auth_flow: "register",
    };
    rerender(createElement(AnalyticsIdentityBridge));

    expect(identityActions).toEqual([
      "identify:account-a",
      "reset",
      "identify:account-b",
    ]);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(identify).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("does not reset or re-identify when only the same account token rotates", async () => {
    currentSession = authedSession;
    const AnalyticsIdentityBridge = await loadBridge();
    const { rerender, unmount } = render(createElement(AnalyticsIdentityBridge));

    currentSession = { ...authedSession, access_token: "rotated-jwt-token" };
    rerender(createElement(AnalyticsIdentityBridge));

    expect(identityActions).toEqual([
      "identify:65f0c0ffee1234567890abcd",
    ]);
    expect(reset).not.toHaveBeenCalled();
    expect(identify).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("clears the identify latch on product_analytics false→true and re-identifies", async () => {
    mockConsent = {
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
    };
    currentSession = authedSession;
    const AnalyticsIdentityBridge = await loadBridge();
    const { rerender, unmount } = render(createElement(AnalyticsIdentityBridge));
    expect(identify).toHaveBeenCalledTimes(1);

    // Same session, still no consent — latch holds; no second identify.
    rerender(createElement(AnalyticsIdentityBridge));
    expect(identify).toHaveBeenCalledTimes(1);

    // Granting consent while sitting still must re-identify (A2 / D3).
    mockConsent = {
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    };
    rerender(createElement(AnalyticsIdentityBridge));
    expect(identify).toHaveBeenCalledTimes(2);
    expect(identify).toHaveBeenLastCalledWith("65f0c0ffee1234567890abcd", {
      region: "TH",
      locale: "en",
      login_state: "authenticated",
      platform: "mobile",
      auth_flow: "login",
    });
    unmount();
  });
});
