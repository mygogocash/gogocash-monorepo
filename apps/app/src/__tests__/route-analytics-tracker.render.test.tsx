import { createElement } from "react";
import { act, render } from "@testing-library/react";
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

import { getAnalyticsMarket } from "@mobile/analytics/analyticsAmbient";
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
/*
 * Ambient `market` sampled at the instant each event is handed to a
 * destination.
 *
 * Asserted instead of the emitted `market` prop because
 * `ALLOWED_SUPER_PROP_KEYS` in packages/analytics-schema/src/project.ts does
 * not list "market", so `projectEventPayload` strips it from EVERY client
 * event before any adapter sees it — `GlobalSuperProperties` declares the
 * field and bus.ts stamps it, but the allowlist drops it again. That gap is a
 * separate defect outside this change's file scope; sampling the ambient
 * dimension at emit time is what RouteAnalyticsTracker actually controls, and
 * it is the value the wire will carry once the allowlist is corrected.
 */
const capturedMarketAtEmit: (string | undefined)[] = [];

let mockPathname = "/";
let mockReady = true;
let mockIsAuthed = false;
// useMobileSessionSnapshot always starts null and resolves on its own async
// session read, so `null` here models "the read has not landed yet".
let mockSessionSnapshot: Record<string, unknown> | null = null;
let mockConsent: GranularConsent = {
  essential: true,
  product_analytics: true,
  session_replay: false,
  marketing_analytics: false,
};

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: mockReady, isAuthed: mockIsAuthed }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mockSessionSnapshot,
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
    capturedMarketAtEmit.length = 0;
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capturedMarketAtEmit.push(getAnalyticsMarket());
        capture(event, props);
      },
    });
    mockPathname = "/";
    mockReady = true;
    mockIsAuthed = false;
    mockSessionSnapshot = null;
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
    vi.useRealTimers();
    unregisterAnalyticsAdapter("PH");
    mockPathname = "/";
    mockReady = true;
    mockIsAuthed = false;
    mockSessionSnapshot = null;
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
    // An authed member always HAS a session, so the snapshot must resolve
    // alongside the guard here — a null snapshot under isAuthed means "the read
    // has not landed", which the tracker now waits on (see the market cases
    // below). No market on it: this case is about login_state only.
    mockSessionSnapshot = { access_token: "t" };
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

  /*
   * #1912 item 7. `setAnalyticsMarket` was already called before the event, so
   * the ticket's "it is called too late" mechanism is wrong — the real defect
   * is the ORDER OF RESOLUTION. useMobileSessionSnapshot runs its own async
   * session read, independent of useAuthGuardSession, and on web the guard is
   * synchronous: `ready` is true on the very first render while the snapshot is
   * still null. The landing page_view therefore fired with `market` absent, and
   * because the path latch then held, no later render could correct it.
   */
  it("carries market on the FIRST page_view when the session snapshot resolves after mount", async () => {
    mockIsAuthed = true;
    mockSessionSnapshot = null;
    const RouteAnalyticsTracker = await loadTracker();
    const { rerender, unmount } = render(createElement(RouteAnalyticsTracker));

    // The guard is ready but the market is not known yet: emitting now would
    // permanently latch a landing page_view with no market dimension.
    expect(capture).not.toHaveBeenCalled();

    mockSessionSnapshot = { access_token: "t", market: "VN" };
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
    // The whole point of the ticket: the FIRST page_view — not the second —
    // carries the market.
    expect(capturedMarketAtEmit).toEqual(["VN"]);
    unmount();
  });

  /*
   * The wait is scoped to the only genuinely ambiguous case. A signed-out
   * visitor has no market to wait for, so holding their landing page_view would
   * be a pure regression.
   */
  it("does not delay the guest landing page_view — there is no market to wait for", async () => {
    mockIsAuthed = false;
    mockSessionSnapshot = null;
    const RouteAnalyticsTracker = await loadTracker();
    const { unmount } = render(createElement(RouteAnalyticsTracker));

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capturedMarketAtEmit).toEqual([undefined]);
    unmount();
  });

  /*
   * The wait is bounded on purpose. `getSession()` can reject (secure-store
   * throw, sandboxed localStorage) and useMobileSessionSnapshot has no catch,
   * so the snapshot can stay null forever. Losing page_view entirely is a worse
   * outcome than losing one dimension, so the event must still fire.
   */
  it("fires without market once the grace window elapses, rather than losing the event", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockIsAuthed = true;
    mockSessionSnapshot = null;
    const RouteAnalyticsTracker = await loadTracker();
    const { unmount } = render(createElement(RouteAnalyticsTracker));

    expect(capture).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      "page_view",
      expect.objectContaining({ page_path: "/", login_state: "authenticated" }),
    );
    expect(capturedMarketAtEmit).toEqual([undefined]);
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
