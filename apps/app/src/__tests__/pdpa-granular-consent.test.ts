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
  getOrCreateConsentId,
  initConsentStoreAsync,
  readGranularConsentSync,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import {
  registerAnalyticsAdapter,
  trackClientEvent,
  unregisterAnalyticsAdapter,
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
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "localStorage");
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
});

describe("PDPA consent withdrawal tears down the live PostHog client", () => {
  /**
   * posthog-react-native keeps a background flush timer and a queue of already
   * captured events. Dropping the reference on withdrawal is not enough — the
   * orphaned instance keeps shipping (and leaks the timer), so withdrawal must
   * actively opt the client out.
   */
  it("createPostHogClient > given consent is withdrawn > then the previous client is opted out", async () => {
    const optOut = vi.fn();
    const reset = vi.fn();
    const shutdown = vi.fn();

    vi.doMock("posthog-react-native", () => ({
      PostHog: class {
        optOut = optOut;
        reset = reset;
        shutdown = shutdown;
        capture = vi.fn();
        identify = vi.fn();
      },
    }));
    vi.resetModules();

    const { createPostHogClient } =
      await import("@mobile/analytics/createPostHogClient");

    // Consent granted → a real client is constructed.
    createPostHogClient(
      { posthogKey: "phc_test", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: true },
    );
    expect(optOut).not.toHaveBeenCalled();

    // Consent withdrawn → the live client must be silenced, not just dropped.
    createPostHogClient(
      { posthogKey: "phc_test", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: false },
    );

    expect(optOut).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);

    vi.doUnmock("posthog-react-native");
    vi.resetModules();
  });
});
