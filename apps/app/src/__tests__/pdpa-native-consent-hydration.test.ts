import { beforeEach, describe, expect, it, vi } from "vitest";

// Native (iOS/Android) analytics consent.
//
// Both vitest suites alias react-native -> react-native-web, so every existing
// consent test runs as Platform.OS === "web". That is exactly how the native
// branch of readAnalyticsConsentGrantedSync could sit at a literal `return false`
// — discarding 100% of iOS/Android analytics for consenting users — while the
// suite stayed green. These tests pin the native path specifically: they must
// fail if the SecureStore pre-hydration is removed.
//
// Platform is mocked before the module under test is imported, because
// cookieConsentStorage reads Platform.OS at call time from a module-scope import.

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

const secureStore = new Map<string, string>();
let secureStoreThrows = false;

vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => {
    if (secureStoreThrows) {
      throw new Error("SecureStore unavailable");
    }
    return secureStore.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    if (secureStoreThrows) {
      throw new Error("SecureStore unavailable");
    }
    secureStore.set(key, value);
  },
}));

import {
  _resetConsentCacheForTesting,
  getActiveConsentPurposes,
  initConsentStoreAsync,
  readAnalyticsConsentGrantedSync,
  readGranularConsentSync,
  writeAnalyticsConsent,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";

const LEGACY_KEY = "pdpa_analytics_consent_v1";
const GRANULAR_KEY = "pdpa_granular_consent_v1";

describe("native consent hydration > given Platform.OS is ios", () => {
  beforeEach(() => {
    secureStore.clear();
    secureStoreThrows = false;
    _resetConsentCacheForTesting();
  });

  // THE regression test for the outage. On main the native branch was
  // `return false`, so this asserted true against a hardcoded false.
  it("given a granted purpose in SecureStore > then the sync read reports granted after hydration", async () => {
    secureStore.set(
      GRANULAR_KEY,
      JSON.stringify({
        essential: true,
        product_analytics: true,
        session_replay: false,
        marketing_analytics: false,
      }),
    );

    await initConsentStoreAsync();

    expect(readAnalyticsConsentGrantedSync()).toBe(true);
  });

  it("given nothing stored > then the sync read fails closed", async () => {
    await initConsentStoreAsync();

    expect(readAnalyticsConsentGrantedSync()).toBe(false);
    expect(readGranularConsentSync()).toEqual({
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
    });
  });

  it("given SecureStore throws > then hydration fails closed rather than propagating", async () => {
    secureStoreThrows = true;

    await expect(initConsentStoreAsync()).resolves.toEqual({
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
    });
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });

  it("given a denied purpose in SecureStore > then the sync read stays false", async () => {
    secureStore.set(
      GRANULAR_KEY,
      JSON.stringify({
        essential: true,
        product_analytics: false,
        session_replay: false,
        marketing_analytics: false,
      }),
    );

    await initConsentStoreAsync();

    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });

  it("given a grant written this session > then it persists to SecureStore and reads back", async () => {
    await initConsentStoreAsync();
    await writeGranularConsent({ product_analytics: true });

    expect(readAnalyticsConsentGrantedSync()).toBe(true);
    expect(secureStore.get(GRANULAR_KEY)).toContain('"product_analytics":true');
  });
});

describe("consent purpose isolation > given the banner grants analytics", () => {
  beforeEach(() => {
    secureStore.clear();
    secureStoreThrows = false;
    _resetConsentCacheForTesting();
  });

  // The banner records only CASHBACK_TRACKING + ANALYTICS_TRACKING server-side
  // (CustomerCookieConsentBanner.tsx). Granting session recording and marketing
  // profiling from the same tap makes the analytics attestation contradict the
  // PDPA record, and pre-consents every user to the PII gate before that UI exists.
  it("writeAnalyticsConsent(true) > then only product_analytics is granted", async () => {
    await writeAnalyticsConsent(true);

    expect(readGranularConsentSync()).toEqual({
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    });
  });

  it("writeAnalyticsConsent(true) > then consent_purposes never claims replay or marketing", async () => {
    await writeAnalyticsConsent(true);

    expect(getActiveConsentPurposes()).toEqual([
      "essential",
      "product_analytics",
    ]);
  });

  it("writeAnalyticsConsent(false) > then every optional purpose stays denied", async () => {
    await writeAnalyticsConsent(true);
    await writeAnalyticsConsent(false);

    expect(readGranularConsentSync()).toEqual({
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
    });
  });

  // Existing users only ever agreed to the single v1 flag. Migration must not
  // widen that into purposes they were never shown.
  it("given only the legacy v1 grant in SecureStore > then migration grants product_analytics alone", async () => {
    secureStore.set(LEGACY_KEY, "granted");

    const hydrated = await initConsentStoreAsync();

    expect(hydrated).toEqual({
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    });
  });

  it("given an explicit granular grant > then a later partial update leaves other purposes intact", async () => {
    await writeGranularConsent({
      product_analytics: true,
      session_replay: true,
    });
    await writeGranularConsent({ session_replay: false });

    expect(readGranularConsentSync()).toEqual({
      essential: true,
      product_analytics: true,
      session_replay: false,
      marketing_analytics: false,
    });
  });
});
