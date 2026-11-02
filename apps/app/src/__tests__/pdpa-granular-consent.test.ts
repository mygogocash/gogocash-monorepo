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
  _resetConsentCacheForTesting,
  CONSENT_POLICY_VERSION,
  getOrCreateConsentId,
  initConsentStoreAsync,
  readCookieConsentDismissedSync,
  readGranularConsentSync,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import {
  registerAnalyticsAdapter,
  trackClientEvent,
  unregisterAnalyticsAdapter,
  wireConsentAnalyticsSink,
} from "@mobile/analytics/bus";

const LEGACY_KEY = "pdpa_analytics_consent_v1";
const GRANULAR_KEY = "pdpa_granular_consent_v1";

function installFakeLocalStorage(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: fake,
    configurable: true,
    writable: true,
  });
  return store;
}

describe("PDPA granular consent", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    unregisterAnalyticsAdapter("Ads");
    // writeGranularConsent POSTs to /pdpa/consent — keep unit tests offline.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
    );
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "localStorage");
    vi.unstubAllGlobals();
    wireConsentAnalyticsSink();
  });

  /**
   * The pre-granular build stored ONE boolean for product analytics. Expanding that
   * to session replay and marketing on the user's behalf is consent the user never
   * gave for those purposes (PDPA s.19 / GDPR Art.7 require purpose-specific
   * consent), so the migration must widen `product_analytics` only.
   */
  it("legacy consent migration > given a legacy granted flag > then grants product analytics only", async () => {
    installFakeLocalStorage({ [LEGACY_KEY]: "granted" });

    const hydrated = await initConsentStoreAsync();

    expect(hydrated.product_analytics).toBe(true);
    expect(hydrated.session_replay).toBe(false);
    expect(hydrated.marketing_analytics).toBe(false);
  });

  it("legacy consent migration > given a legacy granted flag > then the sync read agrees", () => {
    installFakeLocalStorage({ [LEGACY_KEY]: "granted" });

    const consent = readGranularConsentSync();

    expect(consent.product_analytics).toBe(true);
    expect(consent.session_replay).toBe(false);
    expect(consent.marketing_analytics).toBe(false);
  });

  it("legacy consent migration > given a legacy denied flag > then denies everything non-essential", async () => {
    installFakeLocalStorage({ [LEGACY_KEY]: "denied" });

    const hydrated = await initConsentStoreAsync();

    expect(hydrated.product_analytics).toBe(false);
    expect(hydrated.session_replay).toBe(false);
    expect(hydrated.marketing_analytics).toBe(false);
  });

  it("legacy consent migration > given an explicit granular record > then it wins over the legacy flag", async () => {
    installFakeLocalStorage({
      [LEGACY_KEY]: "granted",
      [GRANULAR_KEY]: JSON.stringify({
        storage_version: 2,
        product_analytics: true,
        session_replay: true,
        marketing_analytics: false,
      }),
    });

    const hydrated = await initConsentStoreAsync();

    expect(hydrated.product_analytics).toBe(true);
    expect(hydrated.session_replay).toBe(true);
    expect(hydrated.marketing_analytics).toBe(false);
  });

  it("banner compatibility wrapper > given one analytics grant > then replay and marketing stay denied", async () => {
    installFakeLocalStorage();

    const { writeAnalyticsConsent } =
      await import("@mobile/pdpa/cookieConsentStorage");
    await writeAnalyticsConsent(true);

    expect(readGranularConsentSync()).toEqual({
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    });
  });

  it("stored fan-out migration > given an unversioned record > then it is narrowed and rewritten", async () => {
    const store = installFakeLocalStorage({
      [GRANULAR_KEY]: JSON.stringify({
        product_analytics: true,
        session_replay: true,
        marketing_analytics: true,
      }),
    });

    const hydrated = await initConsentStoreAsync();
    const rewritten = JSON.parse(store.get(GRANULAR_KEY) ?? "{}");

    expect(hydrated).toEqual({
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    });
    expect(rewritten.storage_version).toBe(2);
    expect(rewritten.marketing_analytics).toBe(false);
    expect(typeof rewritten.migrated_at).toBe("string");
    expect(rewritten.decided_at).toBeUndefined();
  });

  it("consent identity > given concurrent callers > then they share one stable id", async () => {
    const store = installFakeLocalStorage();

    const ids = await Promise.all([
      getOrCreateConsentId(),
      getOrCreateConsentId(),
      getOrCreateConsentId(),
    ]);

    expect(new Set(ids).size).toBe(1);
    expect(store.get("pdpa_consent_id_v1")).toBe(ids[0]);
  });

  /**
   * The banner offers per-purpose toggles, so denying marketing must actually stop
   * marketing destinations. Routing on the event dictionary alone sends the event to
   * every destination the policy lists once ANY analytics consent exists.
   */
  it("destination gating > given marketing denied > then marketing destinations receive nothing", async () => {
    installFakeLocalStorage();
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: false,
    });

    const seen: Record<string, number> = { PH: 0, GA: 0, Ads: 0 };
    for (const name of ["PH", "GA", "Ads"] as const) {
      registerAnalyticsAdapter({ name, track: () => void (seen[name] += 1) });
    }

    // complete_registration routes to PH, GA and Ads in EVENT_ROUTING_POLICY.
    trackClientEvent("complete_registration", { auth_provider: "google" });

    expect(seen.PH).toBe(1);
    expect(seen.GA).toBe(0);
    expect(seen.Ads).toBe(0);
  });

  it("destination gating > given marketing granted > then marketing destinations receive the event", async () => {
    installFakeLocalStorage();
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: true,
    });

    const seen: Record<string, number> = { PH: 0, GA: 0, Ads: 0 };
    for (const name of ["PH", "GA", "Ads"] as const) {
      registerAnalyticsAdapter({ name, track: () => void (seen[name] += 1) });
    }

    trackClientEvent("complete_registration", { auth_provider: "google" });

    expect(seen.PH).toBe(1);
    expect(seen.GA).toBe(1);
    expect(seen.Ads).toBe(1);
  });

  it("consent record > given a write > then it is stamped with a version and timestamp for the audit trail", async () => {
    const store = installFakeLocalStorage();

    await writeGranularConsent({ product_analytics: true });

    const raw = store.get(GRANULAR_KEY);
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw as string);
    expect(parsed.storage_version).toBe(2);
    expect(parsed.policy_version).toBeGreaterThanOrEqual(1);
    expect(typeof parsed.decided_at).toBe("string");
    expect(Number.isNaN(Date.parse(parsed.decided_at))).toBe(false);
  });

  it("writeGranularConsent > given a purpose update > then POSTs the decision to /pdpa/consent", async () => {
    installFakeLocalStorage();
    const fetchMock = vi.mocked(globalThis.fetch);

    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: false,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/pdpa\/consent$/),
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
    );
    const [, init] = fetchMock.mock.calls[0] ?? [];
    const body = JSON.parse(String((init as RequestInit | undefined)?.body));
    expect(body.method).toBe("PRIVACY_CENTER");
    expect(body.consentId).toEqual(expect.any(String));
    expect(body.purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purposeCode: "product_analytics",
          granted: true,
        }),
        expect.objectContaining({
          purposeCode: "marketing_analytics",
          granted: false,
        }),
      ]),
    );
  });

  it("writeGranularConsent > given skipRemote > then persists locally without POSTing", async () => {
    installFakeLocalStorage();
    const fetchMock = vi.mocked(globalThis.fetch);

    await writeGranularConsent(
      { product_analytics: true },
      { skipRemote: true },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(readGranularConsentSync().product_analytics).toBe(true);
  });

  it("policy version re-prompt > given stored policy below CONSENT_POLICY_VERSION > then clears banner dismissal", async () => {
    const DISMISSED_KEY = "pdpa_consent_banner_dismissed_v1";
    const store = installFakeLocalStorage({
      [DISMISSED_KEY]: "1",
      [GRANULAR_KEY]: JSON.stringify({
        storage_version: 2,
        policy_version: 0,
        product_analytics: true,
        session_replay: false,
        marketing_analytics: false,
      }),
    });

    expect(CONSENT_POLICY_VERSION).toBeGreaterThan(0);
    await initConsentStoreAsync();

    expect(readCookieConsentDismissedSync()).toBe(false);
    expect(store.get(DISMISSED_KEY)).toBeUndefined();
  });

  it("policy version re-prompt > given current policy_version > then keeps banner dismissal", async () => {
    const DISMISSED_KEY = "pdpa_consent_banner_dismissed_v1";
    installFakeLocalStorage({
      [DISMISSED_KEY]: "1",
      [GRANULAR_KEY]: JSON.stringify({
        storage_version: 2,
        policy_version: CONSENT_POLICY_VERSION,
        product_analytics: true,
        session_replay: false,
        marketing_analytics: false,
      }),
    });

    await initConsentStoreAsync();
    expect(readCookieConsentDismissedSync()).toBe(true);
  });

  it("consent events > given purpose grant > then emits consent_granted via sink before listeners", async () => {
    installFakeLocalStorage();
    const {
      setConsentAnalyticsSink,
      _resetConsentAnalyticsSinkForTesting,
    } = await import("@mobile/pdpa/consentAnalytics");

    const events: Array<{ name: string; props: Record<string, unknown> }> = [];
    let listenersNotified = false;
    setConsentAnalyticsSink((name, props) => {
      expect(listenersNotified).toBe(false);
      events.push({ name, props });
    });

    const { subscribeConsentChange, writeGranularConsent, getOrCreateConsentId } =
      await import("@mobile/pdpa/cookieConsentStorage");
    const unsub = subscribeConsentChange(() => {
      listenersNotified = true;
    });

    await writeGranularConsent({ product_analytics: true });
    const consentId = await getOrCreateConsentId();

    expect(events).toEqual([
      {
        name: "consent_granted",
        props: {
          purposes: ["product_analytics"],
          method: "PRIVACY_CENTER",
          consent_id: consentId,
          cross_border_ack: false,
        },
      },
    ]);
    expect(listenersNotified).toBe(true);

    unsub();
    _resetConsentAnalyticsSinkForTesting();
  });

  it("consent events > given purpose revoke > then emits consent_revoked via sink before listeners", async () => {
    installFakeLocalStorage();
    await writeGranularConsent(
      { product_analytics: true, session_replay: true },
      { skipRemote: true },
    );

    const {
      setConsentAnalyticsSink,
      _resetConsentAnalyticsSinkForTesting,
    } = await import("@mobile/pdpa/consentAnalytics");

    const events: Array<{ name: string; props: Record<string, unknown> }> = [];
    let listenersNotified = false;
    setConsentAnalyticsSink((name, props) => {
      expect(listenersNotified).toBe(false);
      events.push({ name, props });
    });

    const { subscribeConsentChange } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );
    const unsub = subscribeConsentChange(() => {
      listenersNotified = true;
    });

    await writeGranularConsent({ session_replay: false });

    expect(events).toEqual([
      {
        name: "consent_revoked",
        props: { purposes_revoked: ["session_replay"] },
      },
    ]);
    expect(listenersNotified).toBe(true);

    unsub();
    _resetConsentAnalyticsSinkForTesting();
  });

  it("consent events > given skipRemote banner path > then does not client-emit granted/revoked", async () => {
    installFakeLocalStorage();
    const {
      setConsentAnalyticsSink,
      _resetConsentAnalyticsSinkForTesting,
    } = await import("@mobile/pdpa/consentAnalytics");

    const events: string[] = [];
    setConsentAnalyticsSink((name) => {
      events.push(name);
    });

    await writeGranularConsent(
      { product_analytics: true },
      { skipRemote: true, method: "IN_APP_ONBOARDING" },
    );

    // Banner accept/deny already POSTed — server owns banner_shown / denied /
    // granted for that path. Client must not double-emit.
    expect(events).toEqual([]);
    _resetConsentAnalyticsSinkForTesting();
  });
});

describe("PDPA consent withdrawal tears down the live PostHog client", () => {
  /**
   * Native: posthog-react-native keeps a background flush timer and a queue of
   * already-captured events. Dropping the reference on withdrawal is not enough
   * — the orphaned instance keeps shipping (and leaks the timer), so withdrawal
   * must actively opt the client out. Order: null queues → reset → optOut
   * (reset wipes OptedOut) → shutdown. Never flush — pending events must not ship.
   *
   * Tests import createPostHogClient.native explicitly — the default
   * createPostHogClient.ts re-exports the web (posthog-js) path.
   */
  it("createPostHogClient.native > given consent is withdrawn > then the previous client is opted out without flush", async () => {
    const callOrder: string[] = [];
    const optOut = vi.fn(() => {
      callOrder.push("optOut");
      return Promise.resolve();
    });
    const reset = vi.fn(() => {
      callOrder.push("reset");
    });
    const shutdown = vi.fn(() => {
      callOrder.push("shutdown");
      return Promise.resolve();
    });
    const flush = vi.fn(() => {
      callOrder.push("flush");
    });
    const setPersistedProperty = vi.fn((key: string, value: unknown) => {
      callOrder.push(`setPersistedProperty:${key}:${String(value)}`);
    });

    vi.doMock("posthog-react-native", () => ({
      PostHog: class {
        optOut = optOut;
        reset = reset;
        shutdown = shutdown;
        flush = flush;
        setPersistedProperty = setPersistedProperty;
        capture = vi.fn();
        identify = vi.fn();
      },
    }));
    vi.resetModules();

    const { createPostHogClient } =
      await import("@mobile/analytics/createPostHogClient.native");
    const { getRegisteredAnalyticsAdapter } =
      await import("@mobile/analytics/adapters");

    // Consent granted → a real client is constructed and the PH adapter is live.
    createPostHogClient(
      { posthogKey: "phc_test", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: true },
    );
    expect(optOut).not.toHaveBeenCalled();
    expect(getRegisteredAnalyticsAdapter("PH")).toBeDefined();

    // Consent withdrawn → the live client must be silenced, not just dropped.
    createPostHogClient(
      { posthogKey: "phc_test", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: false },
    );

    expect(flush).not.toHaveBeenCalled();
    expect(optOut).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledWith(30_000);
    expect(setPersistedProperty).toHaveBeenCalledWith("queue", null);
    // reset() wipes OptedOut — optOut must land after reset so it sticks.
    expect(callOrder.indexOf("reset")).toBeLessThan(callOrder.indexOf("optOut"));
    expect(callOrder.indexOf("optOut")).toBeLessThan(
      callOrder.indexOf("shutdown"),
    );
    // Adapter unregistered before/during teardown so withdrawn events cannot ship.
    expect(getRegisteredAnalyticsAdapter("PH")).toBeUndefined();

    vi.doUnmock("posthog-react-native");
    vi.resetModules();
  });

  it("createPostHogClient.native > given shutdown rejects > then the rejection is swallowed (no unhandled rejection)", async () => {
    const shutdown = vi.fn(() => Promise.reject(new Error("shutdown boom")));

    vi.doMock("posthog-react-native", () => ({
      PostHog: class {
        optOut = vi.fn(() => Promise.resolve());
        reset = vi.fn();
        shutdown = shutdown;
        setPersistedProperty = vi.fn();
        capture = vi.fn();
        identify = vi.fn();
      },
    }));
    vi.resetModules();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { createPostHogClient } =
      await import("@mobile/analytics/createPostHogClient.native");

    createPostHogClient(
      { posthogKey: "phc_test" },
      { analyticsConsentGranted: true },
    );

    expect(() =>
      createPostHogClient(
        { posthogKey: "phc_test" },
        { analyticsConsentGranted: false },
      ),
    ).not.toThrow();

    // Let the microtask from Promise.resolve(shutdown).catch run.
    await Promise.resolve();
    await Promise.resolve();

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("shutdown"),
      expect.anything(),
    );

    warn.mockRestore();
    vi.doUnmock("posthog-react-native");
    vi.resetModules();
  });

  it("createPostHogClient.web > given consent withdrawn > then opts out without flush", async () => {
    const callOrder: string[] = [];
    const posthogMock = {
      init: vi.fn(() => {
        callOrder.push("init");
      }),
      opt_in_capturing: vi.fn(() => {
        callOrder.push("opt_in_capturing");
      }),
      opt_out_capturing: vi.fn(() => {
        callOrder.push("opt_out_capturing");
      }),
      reset: vi.fn(() => {
        callOrder.push("reset");
      }),
      capture: vi.fn(),
      identify: vi.fn(),
      // #4941: after opt-in the client rewrites PostHog's stored first-landing
      // pair through these two public methods.
      get_property: vi.fn(() => undefined),
      register: vi.fn(),
    };

    vi.doMock("posthog-js", () => ({
      default: posthogMock,
    }));
    vi.resetModules();

    const { createPostHogClient } =
      await import("@mobile/analytics/createPostHogClient.web");
    const { getRegisteredAnalyticsAdapter } =
      await import("@mobile/analytics/adapters");

    createPostHogClient(
      { posthogKey: "phc_web", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: true },
    );
    expect(getRegisteredAnalyticsAdapter("PH")).toBeDefined();
    expect(posthogMock.init).toHaveBeenCalledWith(
      "phc_web",
      expect.objectContaining({
        autocapture: {
          dom_event_allowlist: ["click"],
          capture_copied_text: false,
        },
        capture_pageview: false,
        capture_pageleave: true,
        capture_heatmaps: true,
        rageclick: true,
        opt_out_capturing_by_default: true,
        person_profiles: "identified_only",
      }),
    );

    createPostHogClient(
      { posthogKey: "phc_web", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: false },
    );

    expect(getRegisteredAnalyticsAdapter("PH")).toBeUndefined();
    expect(callOrder).toContain("reset");
    expect(callOrder).toContain("opt_out_capturing");
    expect(callOrder.indexOf("reset")).toBeLessThan(
      callOrder.indexOf("opt_out_capturing"),
    );

    vi.doUnmock("posthog-js");
    vi.resetModules();
  });
});
