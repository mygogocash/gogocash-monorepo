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
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

// Behavioral render coverage for RouteAnalyticsTracker (A2 consent latch + A3
// login_state via useAuthGuardSession + D1 ambient + D2 bus path). Controllable
// pathname / session / consent; captures observed via a registered adapter.

const capture = vi.fn();

let mockPathname = "/";
let mockReady = true;
let mockIsAuthed = false;
let mockConsent: GranularConsent = {
  essential: true,
  product_analytics: true,
  session_replay: false,
  marketing_analytics: false,
};

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: mockReady, isAuthed: mockIsAuthed }),
}));

vi.mock("@mobile/pdpa/consentStore", () => ({
  useConsentStore: () => ({
    consent: mockConsent,
    updateConsent: vi.fn(),
  }),
}));

vi.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

async function loadTracker() {
  const mod = await import("@mobile/analytics/RouteAnalyticsTracker");
  return mod.RouteAnalyticsTracker;
}

describe("RouteAnalyticsTracker (render)", () => {
  beforeEach(async () => {
    capture.mockClear();
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capture(event, props);
      },
    });
    mockPathname = "/";
    mockReady = true;
    mockIsAuthed = false;
    mockConsent = {
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    };
    await writeGranularConsent(
      { product_analytics: true },
      { skipRemote: true },
    );
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    mockPathname = "/";
    mockReady = true;
    mockIsAuthed = false;
  });

  it("mounts without throwing and renders nothing (null component)", async () => {
    const RouteAnalyticsTracker = await loadTracker();
    const { container, unmount } = render(createElement(RouteAnalyticsTracker));
    expect(container.textContent).toBe("");
    unmount();
  });

  it("does not throw when re-rendered (effect re-runs on the same path are safe)", async () => {
    const RouteAnalyticsTracker = await loadTracker();
    const { rerender, unmount } = render(createElement(RouteAnalyticsTracker));
    expect(() => rerender(createElement(RouteAnalyticsTracker))).not.toThrow();
    unmount();
  });

  it("mounts silently — no console.error from the effect or the no-op analytics path", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const RouteAnalyticsTracker = await loadTracker();
    const { unmount } = render(createElement(RouteAnalyticsTracker));
    expect(spy).not.toHaveBeenCalled();
    unmount();
    spy.mockRestore();
  });

  it("fires page_view with login_state from useAuthGuardSession once ready", async () => {
    mockReady = false;
    mockIsAuthed = false;
    const RouteAnalyticsTracker = await loadTracker();
    const { rerender, unmount } = render(createElement(RouteAnalyticsTracker));

    // Not ready yet — must not latch a guest page_view against the landing path.
    expect(capture).not.toHaveBeenCalled();

    mockReady = true;
    mockIsAuthed = true;
    rerender(createElement(RouteAnalyticsTracker));

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      "page_view",
      expect.objectContaining({
        page_path: "/",
        page_type: "home",
        login_state: "authenticated",
      }),
    );
    expect(capture.mock.calls[0][1]).not.toHaveProperty("site_name");
    unmount();
  });

  it("dedupes page_view for the same pathname until the path changes", async () => {
    const RouteAnalyticsTracker = await loadTracker();
    const { rerender, unmount } = render(createElement(RouteAnalyticsTracker));
    expect(capture).toHaveBeenCalledTimes(1);

    rerender(createElement(RouteAnalyticsTracker));
    expect(capture).toHaveBeenCalledTimes(1);

    mockPathname = "/wallet";
    rerender(createElement(RouteAnalyticsTracker));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenLastCalledWith(
      "page_view",
      expect.objectContaining({
        page_path: "/wallet",
        login_state: "guest",
        referrer_page_type: "home",
      }),
    );
    unmount();
  });

  it("clears the path latch on product_analytics false→true and re-fires landing page_view", async () => {
    // skipRemote: denying would otherwise emit consent_revoked via the PH adapter
    // and poison the capture count before page_view is asserted.
    await writeGranularConsent(
      { product_analytics: false },
      { skipRemote: true },
    );
    mockConsent = {
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
    };
    const RouteAnalyticsTracker = await loadTracker();
    const { rerender, unmount } = render(createElement(RouteAnalyticsTracker));
    // Bus drops page_view without product_analytics consent.
    expect(capture).toHaveBeenCalledTimes(0);

    // Same pathname, still no consent — latch holds; no fire after grant storage alone.
    rerender(createElement(RouteAnalyticsTracker));
    expect(capture).toHaveBeenCalledTimes(0);

    // Granting consent while the user sits still must re-fire (A2 / D3).
    await writeGranularConsent(
      { product_analytics: true },
      { skipRemote: true },
    );
    mockConsent = {
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    };
    rerender(createElement(RouteAnalyticsTracker));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenLastCalledWith(
      "page_view",
      expect.objectContaining({
        page_path: "/",
        page_type: "home",
      }),
    );
    unmount();
  });
});
