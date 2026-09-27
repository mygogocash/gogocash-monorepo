import { act, renderHook, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getMobileEnv } from "@mobile/config/env";
import {
  APP_CHROME_CACHE_STORAGE_KEY,
  fetchAppChrome,
  resetAppChromeCacheForTests,
  setAppChromeCacheStoreForTests,
  useAppChromeStatus,
} from "@mobile/navigation/appChrome";

/*
 * The onboarding gate latches the first decidable app-chrome answer. Owner
 * decision 7: on a fresh install in a launched market that answer must not be
 * the network's (up to 2.5 s) — and on later launches it is the persisted one.
 */

const originalPlatform = Platform.OS;
/** A GET that never lands, so anything settled came from the device. */
const hangingFetch = vi.fn(() => new Promise<Response>(() => {}));

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

beforeEach(() => {
  Platform.OS = "ios";
  resetAppChromeCacheForTests();
  vi.stubGlobal("fetch", hangingFetch);
  // The launched-market seed ships with Launch V2; flag-off cases say so.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "1");
});

afterEach(() => {
  Platform.OS = originalPlatform;
  setAppChromeCacheStoreForTests(null);
  resetAppChromeCacheForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const chromeOk = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;

function deferredResponse() {
  let resolve: (value: Response) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAppChromeStatus on a cold start", () => {
  it("fresh install, launched market > settles with onboarding enabled without the GET", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.chrome.features.onboarding).toBe("live");
  });

  it("persisted answer > settles on it (an admin 'hidden' is honoured) without the GET", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore({
        [APP_CHROME_CACHE_STORAGE_KEY]: JSON.stringify({
          v: 1,
          byMarket: {
            TH: { market: "TH", features: { onboarding: "hidden" } },
          },
        }),
      }),
    );
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.chrome.features.onboarding).toBe("hidden");
  });

  it("fresh install, launched market, Launch V2 off > waits for the GET (the seed is Launch V2 only)", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    setAppChromeCacheStoreForTests(memoryStore());
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.settled).toBe(false);
    expect(result.current.chrome.features.onboarding).toBe("hidden");
  });

  it("unlaunched market > still waits for the GET", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const { result } = renderHook(() => useAppChromeStatus("US"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.settled).toBe(false);
  });
});

describe("useAppChromeStatus source", () => {
  it("fresh install > the early settle is the seed, not an answer", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.source).toBe("seed");
  });

  it("persisted answer > source persisted", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore({
        [APP_CHROME_CACHE_STORAGE_KEY]: JSON.stringify({
          v: 1,
          byMarket: { TH: { market: "TH", features: { welcome_v2: "live" } } },
        }),
      }),
    );
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.source).toBe("persisted"));
    expect(result.current.chrome.features.welcome_v2).toBe("live");
  });

  it("the GET lands > source network with the admin's answer", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: true,
            status: 200,
            json: async () => ({
              market: "TH",
              features: { onboarding: "live", welcome_v2: "live" },
            }),
          }) as unknown as Response,
      ),
    );
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.source).toBe("network"));
    expect(result.current.chrome.features.welcome_v2).toBe("live");
  });
});

describe("useAppChromeStatus hears answers other callers fetched", () => {
  /*
   * The launch shell read (CustomerShellProvider) asks app-chrome before any
   * screen mounts. /onboarding's capped wait must see that answer when it
   * lands, not only the answer to a GET of its own.
   */
  it("a GET the launch started before mount lands after mount > the hook settles on it, with no second GET", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const launchGet = deferredResponse();
    const fetchSpy = vi.fn(() => launchGet.promise);
    vi.stubGlobal("fetch", fetchSpy);
    void fetchAppChrome(getMobileEnv().apiUrl, fetchSpy as unknown as typeof fetch, "TH");

    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await act(async () => {
      launchGet.resolve(
        chromeOk({ market: "TH", features: { onboarding: "live", welcome_v2: "live" } }),
      );
    });
    await waitFor(() => expect(result.current.source).toBe("network"));
    expect(result.current.chrome.features.welcome_v2).toBe("live");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("an answer stored by another caller while this hook's own GET hangs > the hook hears it at once", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.source).toBe("seed");

    await act(async () => {
      await fetchAppChrome(
        "https://api-other.gogocash.co",
        vi.fn(async () =>
          chromeOk({ market: "TH", features: { welcome_v2: "live" } }),
        ) as unknown as typeof fetch,
        "TH",
      );
    });
    expect(result.current.source).toBe("network");
    expect(result.current.chrome.features.welcome_v2).toBe("live");
  });
});

describe("useAppChromeStatus fetched", () => {
  it("offline fresh install > fetched once the GET fails, still the seed", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const get = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(() => get.promise));
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.fetched).toBe(false);

    await act(async () => {
      get.reject(new Error("offline"));
    });
    await waitFor(() => expect(result.current.fetched).toBe(true));
    expect(result.current.source).toBe("seed");
    expect(result.current.settled).toBe(true);
  });

  it("offline fresh install, Launch V2 off > the failed GET settles it (onboarding off, as before the seed)", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    setAppChromeCacheStoreForTests(memoryStore());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const { result } = renderHook(() => useAppChromeStatus("TH"));
    await waitFor(() => expect(result.current.fetched).toBe(true));
    expect(result.current.settled).toBe(true);
    expect(result.current.chrome.features.onboarding).toBe("hidden");
  });
});
