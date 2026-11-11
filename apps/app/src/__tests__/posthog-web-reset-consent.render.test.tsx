import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";

// #5059: posthog-js reset() also clears its stored consent, and the web client
// starts with opt_out_capturing_by_default, so a logout or an account switch
// left PostHog capturing nothing until the next page load. These tests drive
// the real identity bridge, bus and web client against the posthog-js stub,
// which models that consent behaviour (posthogJsStub.ts). The real package is
// pinned by posthog-reset-consent-contract.test.ts.

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

let currentSession: MobileSession | null = null;

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => currentSession,
}));

// The bridge reads the consent the bus gate reads, so a test grants it once.
vi.mock("@mobile/pdpa/consentStore", async () => {
  const storage = await import("@mobile/pdpa/cookieConsentStorage");
  return {
    useConsentStore: () => ({
      consent: storage.readGranularConsentSync(),
      updateConsent: vi.fn(),
    }),
  };
});

type StubCall = { method: string; args: unknown[] };

type PostHogStub = {
  __reset: () => void;
  __setLandingPair: (pair: { r: unknown; u: unknown } | null) => void;
  __getState: () => {
    optedOut: boolean;
    calls: StubCall[];
    sent: StubCall[];
  };
  capture: (...args: unknown[]) => void;
  get_property: (name: string) => unknown;
  has_opted_in_capturing: () => boolean;
  opt_out_capturing: () => void;
  reset: () => void;
};

const CONFIG = { posthogKey: "phc_web" };
const GRANTED = { analyticsConsentGranted: true };
const WITHDRAWN = { analyticsConsentGranted: false };

const accountA: MobileSession = {
  access_token: "account-a-token",
  _id: "65f0c0ffee1234567890abcd",
  region: "TH",
  auth_flow: "login",
  provider: "firebase",
};

const accountB: MobileSession = {
  access_token: "account-b-token",
  _id: "65f0c0ffee1234567890abce",
  region: "TH",
  auth_flow: "register",
  provider: "firebase",
};

async function loadWorld(options: { consentGranted?: boolean } = {}) {
  vi.resetModules();
  const stub = await import("posthog-js");
  const posthog = (stub as unknown as { default: PostHogStub }).default;
  posthog.__reset();
  const storage = await import("@mobile/pdpa/cookieConsentStorage");
  storage._resetConsentCacheForTesting();
  // Written before any client exists, so the consent events it emits reach no
  // adapter and the stub only sees what a test sends.
  await storage.writeGranularConsent({
    product_analytics: options.consentGranted ?? true,
  });
  const web = await import("@mobile/analytics/createPostHogClient.web");
  const bus = await import("@mobile/analytics/bus");
  const { AnalyticsIdentityBridge } =
    await import("@mobile/analytics/AnalyticsIdentityBridge");
  // The render setup wraps render() in providers it loaded before the reset, so
  // the bridge would read another copy of the locale context. Mount it under
  // the provider from this registry instead.
  const { render } = await vi.importActual<
    typeof import("@testing-library/react")
  >("@testing-library/react");
  const { LocaleProvider } = await import("@mobile/i18n/LocaleProvider");
  const tree = () =>
    createElement(LocaleProvider, {}, createElement(AnalyticsIdentityBridge));
  function mountBridge() {
    const view = render(tree());
    return { rerender: () => view.rerender(tree()), unmount: view.unmount };
  }
  return { posthog, web, bus, mountBridge };
}

function methodCount(posthog: PostHogStub, method: string): number {
  return posthog.__getState().calls.filter((call) => call.method === method)
    .length;
}

function methodTrail(posthog: PostHogStub, methods: string[]): string[] {
  return posthog
    .__getState()
    .calls.map((call) => call.method)
    .filter((method) => methods.includes(method));
}

/** Sign-up events that reached the stub while it was not opted out. */
function sentSignUps(posthog: PostHogStub): number {
  return posthog
    .__getState()
    .sent.filter((call) => call.args[0] === "complete_registration").length;
}

function signUp(bus: typeof import("@mobile/analytics/bus")): void {
  bus.trackClientEvent("complete_registration", { auth_provider: "google" });
}

describe("web PostHog after a reset (#5059)", () => {
  beforeEach(() => {
    currentSession = null;
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("consent still granted", () => {
    it("a logout through the identity bridge keeps events reaching PostHog", async () => {
      const { posthog, web, bus, mountBridge } = await loadWorld();
      web.createPostHogClient(CONFIG, GRANTED);
      currentSession = accountA;
      const { rerender, unmount } = mountBridge();
      signUp(bus);
      // The harness delivers while consented, so a later miss means something.
      expect(sentSignUps(posthog)).toBe(1);

      currentSession = null;
      rerender();
      expect(methodCount(posthog, "reset")).toBe(1);

      signUp(bus);
      expect(sentSignUps(posthog)).toBe(2);
      unmount();
    });

    it("an account switch opts in again before the next account is identified", async () => {
      const { posthog, web, bus, mountBridge } = await loadWorld();
      web.createPostHogClient(CONFIG, GRANTED);
      currentSession = accountA;
      const { rerender, unmount } = mountBridge();

      currentSession = accountB;
      rerender();

      expect(
        methodTrail(posthog, ["opt_in_capturing", "identify", "reset"]),
      ).toEqual([
        "opt_in_capturing", // the first grant
        "identify", // account A
        "reset",
        "opt_in_capturing", // consent is still granted
        "identify", // account B, captured with consent on
      ]);
      signUp(bus);
      expect(sentSignUps(posthog)).toBe(1);
      unmount();
    });

    it("posthogAnalytics.reset() keeps events reaching PostHog", async () => {
      const { posthog, web } = await loadWorld();
      web.createPostHogClient(CONFIG, GRANTED);

      web.posthogAnalytics.reset();
      web.posthogAnalytics.capture("complete_registration", {
        auth_provider: "google",
      });

      expect(sentSignUps(posthog)).toBe(1);
    });

    it("scrubs the landing pair that opting in again makes posthog-js store (#4941)", async () => {
      const { posthog, web } = await loadWorld();
      // What the page would hand posthog-js whenever it stores a fresh pair.
      posthog.__setLandingPair({
        r: "https://app.gogocash.co/auth/line-callback?code=abc&state=xyz",
        u: "https://app.gogocash.co/?referral_id=64f0c0ffee&utm_source=line#tgWebAppData=x",
      });
      const surface = web.createPostHogClient(CONFIG, GRANTED);

      // reset() clears the stored pair; opting in stores a new, raw one.
      surface.reset();

      expect(posthog.get_property("$initial_person_info")).toEqual({
        r: "https://app.gogocash.co/auth/line-callback",
        u: "https://app.gogocash.co/?utm_source=line",
      });
    });
  });

  describe("consent never widens", () => {
    it("declined: a login and logout through the bridge opt nothing in", async () => {
      const { posthog, web, bus, mountBridge } = await loadWorld({
        consentGranted: false,
      });
      web.createPostHogClient(CONFIG, WITHDRAWN);
      currentSession = accountA;
      const { rerender, unmount } = mountBridge();

      currentSession = null;
      rerender();
      signUp(bus);

      expect(methodCount(posthog, "opt_in_capturing")).toBe(0);
      expect(posthog.__getState().optedOut).toBe(true);
      expect(posthog.__getState().sent).toEqual([]);
      unmount();
    });

    it("withdrawn: a reset from a surface that outlived the client opts nothing in", async () => {
      const { posthog, web } = await loadWorld();
      const surface = web.createPostHogClient(CONFIG, GRANTED);
      // The provider rebuilds the client when the member withdraws: reset, then opt out.
      web.createPostHogClient(CONFIG, WITHDRAWN);
      const optIns = methodCount(posthog, "opt_in_capturing");

      surface.reset();
      web.posthogAnalytics.reset();
      surface.capture("complete_registration", { auth_provider: "google" });

      expect(methodCount(posthog, "opt_in_capturing")).toBe(optIns);
      expect(posthog.__getState().optedOut).toBe(true);
      expect(sentSignUps(posthog)).toBe(0);
    });

    it("opted out in another tab: a logout here does not opt back in", async () => {
      const { posthog, web, bus, mountBridge } = await loadWorld();
      web.createPostHogClient(CONFIG, GRANTED);
      currentSession = accountA;
      const { rerender, unmount } = mountBridge();
      // posthog-js reads its consent from a store the tabs share, so this tab
      // is opted out while its own consent flag still says granted.
      posthog.opt_out_capturing();
      const optIns = methodCount(posthog, "opt_in_capturing");

      currentSession = null;
      rerender();
      signUp(bus);

      expect(methodCount(posthog, "reset")).toBe(1);
      expect(methodCount(posthog, "opt_in_capturing")).toBe(optIns);
      expect(posthog.__getState().optedOut).toBe(true);
      expect(sentSignUps(posthog)).toBe(0);
      unmount();
    });

    it("withdrawn while reset() throws: the opt-out still runs and stays applied (#6105)", async () => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const { posthog, web } = await loadWorld();
      const surface = web.createPostHogClient(CONFIG, GRANTED);
      vi.spyOn(posthog, "reset").mockImplementationOnce(() => {
        throw new Error("storage blocked");
      });

      web.createPostHogClient(CONFIG, WITHDRAWN);
      expect(methodCount(posthog, "opt_out_capturing")).toBe(1);
      expect(posthog.__getState().optedOut).toBe(true);

      surface.reset();
      web.posthogAnalytics.reset();
      surface.capture("complete_registration", { auth_provider: "google" });
      posthog.capture("complete_registration", { auth_provider: "google" });

      expect(posthog.__getState().optedOut).toBe(true);
      expect(sentSignUps(posthog)).toBe(0);
      expect(warn).toHaveBeenCalledWith(
        "[analytics] PostHog reset failed during teardown",
        expect.any(Error),
      );
    });

    it("withdrawn with a teardown that threw: a later reset does not reopen capture", async () => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const { posthog, web } = await loadWorld();
      const surface = web.createPostHogClient(CONFIG, GRANTED);
      // Both posthog-js calls throw, so the app has withdrawn while the
      // library still holds the grant.
      vi.spyOn(posthog, "reset").mockImplementationOnce(() => {
        throw new Error("storage blocked");
      });
      vi.spyOn(posthog, "opt_out_capturing").mockImplementationOnce(() => {
        throw new Error("storage blocked");
      });
      web.createPostHogClient(CONFIG, WITHDRAWN);
      expect(warn).toHaveBeenCalledWith(
        "[analytics] PostHog opt-out failed during teardown",
        expect.any(Error),
      );
      expect(posthog.has_opted_in_capturing()).toBe(true);
      const optIns = methodCount(posthog, "opt_in_capturing");

      surface.reset();

      expect(methodCount(posthog, "opt_in_capturing")).toBe(optIns);
      expect(posthog.__getState().optedOut).toBe(true);
    });
  });
});
