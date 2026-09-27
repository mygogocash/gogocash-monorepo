import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APP_CHROME_CACHE_STORAGE_KEY,
  APP_CHROME_HYDRATION_BUDGET_MS,
  chromeStatusBeforeFetch,
  currentAppChromeStatus,
  fetchAppChrome,
  hydrateAppChromeCache,
  resetAppChromeCacheForTests,
  setAppChromeCacheStoreForTests,
  subscribeAppChrome,
} from "@mobile/navigation/appChrome";

/*
 * Owner decision 7 (2026-09-27): the first-run Welcome must not wait on
 * GET /app-chrome (2.5 s timeout, measured 2.2 s skeleton on a Seeker APK).
 * - The last good chrome is persisted per market and answers the next launch
 *   at once.
 * - With nothing persisted (a fresh install), a launched market is treated as
 *   onboarding-enabled instead of waiting for the network.
 * The compiled contract default (onboarding hidden) is untouched; this is the
 * app's pre-fetch answer only, native only, and (splash review) only in a
 * Launch V2 build: the persisted last-good is for everyone, the launched-market
 * seed is not.
 */

const API = "https://api-staging.gogocash.co";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
  };
}

const okResponse = (payload: unknown) =>
  ({ json: async () => payload, ok: true, status: 200 }) as unknown as Response;

function persisted(byMarket: Record<string, unknown>): Record<string, string> {
  return {
    [APP_CHROME_CACHE_STORAGE_KEY]: JSON.stringify({ v: 1, byMarket }),
  };
}

beforeEach(() => {
  resetAppChromeCacheForTests();
  // The launched-market seed ships with Launch V2; each flag-off case says so.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "1");
});

afterEach(() => {
  setAppChromeCacheStoreForTests(null);
  resetAppChromeCacheForTests();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const offline = () =>
  vi.fn(async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

describe("persisted last-good chrome", () => {
  it("uses a versioned storage key", () => {
    expect(APP_CHROME_CACHE_STORAGE_KEY).toBe("gogocash.appChrome.lastGood.v1");
  });

  it("given a successful GET > then the payload is persisted under its market", async () => {
    const store = memoryStore();
    setAppChromeCacheStoreForTests(store);
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { onboarding: "hidden" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    await vi.waitFor(() => expect(store.setItem).toHaveBeenCalled());
    const saved = JSON.parse(
      store.data.get(APP_CHROME_CACHE_STORAGE_KEY) ?? "{}",
    );
    expect(saved.byMarket.TH.features.onboarding).toBe("hidden");
  });

  it("given a persisted answer > then the next launch settles on it before any GET", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { onboarding: "hidden" } } }),
      ),
    );
    await hydrateAppChromeCache();
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.settled).toBe(true);
    expect(status.chrome.features.onboarding).toBe("hidden");
  });

  it("re-validates persisted data like a network answer: junk is ignored", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { features: { onboarding: "definitely" } } }),
      ),
    );
    await hydrateAppChromeCache();
    // Junk → no last-good → the launched-market default applies instead.
    expect(
      chromeStatusBeforeFetch("TH", "ios").chrome.features.onboarding,
    ).toBe("live");
  });

  it("an unreadable or corrupt store never breaks the launch", async () => {
    setAppChromeCacheStoreForTests({
      getItem: async () => "{not json",
      setItem: async () => {},
    });
    await expect(hydrateAppChromeCache()).resolves.toBeUndefined();
    setAppChromeCacheStoreForTests({
      getItem: async () => {
        throw new Error("blocked");
      },
      setItem: async () => {},
    });
    resetAppChromeCacheForTests();
    await expect(hydrateAppChromeCache()).resolves.toBeUndefined();
  });

  it("keeps other markets when one is saved", async () => {
    const store = memoryStore(
      persisted({ VN: { market: "VN", bottom_nav_4: "favorites" } }),
    );
    setAppChromeCacheStoreForTests(store);
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { onboarding: "live" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    await vi.waitFor(() => expect(store.setItem).toHaveBeenCalled());
    const saved = JSON.parse(
      store.data.get(APP_CHROME_CACHE_STORAGE_KEY) ?? "{}",
    );
    expect(Object.keys(saved.byMarket).sort()).toEqual(["TH", "VN"]);
  });
});

describe("chromeStatusBeforeFetch: fresh install", () => {
  it.each(["TH", "VN", "PH", "LA"])(
    "given launched market %s and nothing persisted > then settled with onboarding enabled",
    (market) => {
      const status = chromeStatusBeforeFetch(market, "android");
      expect(status.settled).toBe(true);
      expect(status.chrome.features.onboarding).toBe("live");
    },
  );

  it("given a market that is not launched > then it still waits for the GET", () => {
    const status = chromeStatusBeforeFetch("US", "ios");
    expect(status.settled).toBe(false);
    expect(status.chrome.features.onboarding).toBe("hidden");
  });

  it("given web > then it waits for the GET as before (web never onboards)", () => {
    expect(chromeStatusBeforeFetch("TH", "web").settled).toBe(false);
  });

  it("only the onboarding slot is optimistic: the rest stays the compiled launch seed", () => {
    const status = chromeStatusBeforeFetch("VN", "ios");
    expect(status.chrome.bottom_nav_4).toBe("favorites");
    expect(status.chrome.features.spend).toBe("hidden");
    expect(status.chrome.features.welcome_v2).toBe("hidden");
  });
});

describe("persisted last-good: Welcome 2.0 and shell round-trip", () => {
  it("given a GET with welcome_v2 live and shell v2 > then the next launch reads both back before any GET", async () => {
    const store = memoryStore();
    setAppChromeCacheStoreForTests(store);
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({
          market: "TH",
          features: { onboarding: "live", welcome_v2: "live" },
          feature_badges: { welcome_v2: "beta" },
          customer: { shell: "v2" },
        }),
      ) as unknown as typeof fetch,
      "TH",
    );
    await vi.waitFor(() => expect(store.setItem).toHaveBeenCalled());

    // Next cold start: nothing in memory, only what the device kept.
    resetAppChromeCacheForTests();
    setAppChromeCacheStoreForTests(memoryStore(Object.fromEntries(store.data)));
    await hydrateAppChromeCache();
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.settled).toBe(true);
    expect(status.chrome.features.welcome_v2).toBe("live");
    expect(status.chrome.feature_badges.welcome_v2).toBe("beta");
    expect(status.chrome.customer.shell).toBe("v2");
  });
});

describe("chrome status source: where a settled answer came from", () => {
  /*
   * `settled` alone cannot tell "the admin said so" from "we assumed so": the
   * launched-market seed settles at once with only onboarding switched on.
   * The onboarding route has to wait for a real answer before it picks
   * between today's intro and Welcome 2.0, so the status names its source.
   */
  it("fresh install, launched market > settled on the seed", () => {
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.settled).toBe(true);
    expect(status.source).toBe("seed");
  });

  it("unlaunched market > not settled, still the seed", () => {
    const status = chromeStatusBeforeFetch("US", "ios");
    expect(status.settled).toBe(false);
    expect(status.source).toBe("seed");
  });

  it("persisted answer > source persisted", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { welcome_v2: "live" } } }),
      ),
    );
    await hydrateAppChromeCache();
    expect(chromeStatusBeforeFetch("TH", "ios").source).toBe("persisted");
  });

  it("answer fetched this session > source network, even over a persisted one", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { welcome_v2: "hidden" } } }),
      ),
    );
    await hydrateAppChromeCache();
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { welcome_v2: "live" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.source).toBe("network");
    expect(status.chrome.features.welcome_v2).toBe("live");
  });

  it("a failed GET with a persisted answer > still persisted, never network", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { welcome_v2: "live" } } }),
      ),
    );
    await hydrateAppChromeCache();
    await fetchAppChrome(
      API,
      vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
      "TH",
    );
    expect(chromeStatusBeforeFetch("TH", "ios").source).toBe("persisted");
  });
});

describe("launched-market first-run seed ships with Launch V2 only (splash review)", () => {
  it("given Launch V2 off > a fresh install in a launched market waits for the GET, as before the seed", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.settled).toBe(false);
    expect(status.source).toBe("seed");
    expect(status.chrome.features.onboarding).toBe("hidden");
  });

  it("given Launch V2 unset > the same: fail closed", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", undefined);
    expect(chromeStatusBeforeFetch("VN", "android").settled).toBe(false);
  });

  it("given Launch V2 off > the persisted last-good still answers at once (it is for everyone)", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { onboarding: "live" } } }),
      ),
    );
    await hydrateAppChromeCache();
    const status = chromeStatusBeforeFetch("TH", "ios");
    expect(status.settled).toBe(true);
    expect(status.source).toBe("persisted");
    expect(status.chrome.features.onboarding).toBe("live");
  });
});

describe("one GET per market at a time", () => {
  /*
   * A cold start asks for the same market from the launch shell read, the
   * bottom bar and the onboarding gate within a few milliseconds. They share
   * one request, so every caller sees the same answer at the same moment.
   */
  it("given three concurrent callers for one market > one request, one answer for all", async () => {
    const answer = deferred<Response>();
    const fetchImpl = vi.fn(() => answer.promise) as unknown as typeof fetch;
    const calls = [
      fetchAppChrome(API, fetchImpl, "TH"),
      fetchAppChrome(API, fetchImpl, "th"),
      fetchAppChrome(API, fetchImpl, " TH "),
    ];
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    answer.resolve(okResponse({ market: "TH", features: { welcome_v2: "live" } }));
    const results = await Promise.all(calls);
    expect(results[0]?.features.welcome_v2).toBe("live");
    expect(results[1]).toBe(results[0]);
    expect(results[2]).toBe(results[0]);
  });

  it("given another market > it is its own request", () => {
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => {}),
    ) as unknown as typeof fetch;
    void fetchAppChrome(API, fetchImpl, "TH");
    void fetchAppChrome(API, fetchImpl, "VN");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("given the shared request resolved > the next call asks again (no session-long cache)", async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse({ market: "TH", features: { onboarding: "live" } }),
    ) as unknown as typeof fetch;
    await fetchAppChrome(API, fetchImpl, "TH");
    await fetchAppChrome(API, fetchImpl, "TH");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("given the shared request fails > every caller settles on last-good (nothing on a fresh install)", async () => {
    const answer = deferred<Response>();
    const fetchImpl = vi.fn(() => answer.promise) as unknown as typeof fetch;
    const calls = [
      fetchAppChrome(API, fetchImpl, "TH"),
      fetchAppChrome(API, fetchImpl, "TH"),
    ];
    answer.reject(new Error("offline"));
    await expect(Promise.all(calls)).resolves.toEqual([undefined, undefined]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("a shared GET never outlives its timeout", () => {
  it("given a transport that ignores the abort > every caller still resolves at the timeout, and the next call asks again", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => {}),
    ) as unknown as typeof fetch;
    const calls = Promise.all([
      fetchAppChrome(API, fetchImpl, "TH"),
      fetchAppChrome(API, fetchImpl, "TH"),
    ]);
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(calls).resolves.toEqual([undefined, undefined]);
    void fetchAppChrome(API, fetchImpl, "TH");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("app-chrome listeners: an answer any caller stored reaches every reader", () => {
  it("given a subscriber > it hears its market's answer the moment it is stored, and not another market's", async () => {
    // Read the device first: that read is news for every market.
    setAppChromeCacheStoreForTests(memoryStore());
    await hydrateAppChromeCache();
    const th = vi.fn();
    const vn = vi.fn();
    subscribeAppChrome("TH", th);
    subscribeAppChrome("vn", vn);
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { welcome_v2: "live" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    expect(th).toHaveBeenCalled();
    expect(vn).not.toHaveBeenCalled();
    const status = currentAppChromeStatus("TH", "ios");
    expect(status.source).toBe("network");
    expect(status.settled).toBe(true);
    expect(status.chrome.features.welcome_v2).toBe("live");
  });

  it("given a failed GET > subscribers hear it too (this session's request has resolved)", async () => {
    const listener = vi.fn();
    subscribeAppChrome("TH", listener);
    await fetchAppChrome(API, offline(), "TH");
    expect(listener).toHaveBeenCalled();
  });

  it("given the device cache is read > subscribers hear it", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { welcome_v2: "live" } } }),
      ),
    );
    const listener = vi.fn();
    subscribeAppChrome("TH", listener);
    await hydrateAppChromeCache();
    expect(listener).toHaveBeenCalled();
    expect(currentAppChromeStatus("TH", "ios").source).toBe("persisted");
  });

  it("given an unsubscribe > it hears nothing more", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppChrome("TH", listener);
    unsubscribe();
    await fetchAppChrome(API, offline(), "TH");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("fetched: this session's GET resolved, answered or not", () => {
  /*
   * The onboarding route waits (capped) for a real answer before it picks an
   * intro. Offline on a fresh install the GET fails fast; waiting out the cap
   * after that shows a blank screen for nothing. `fetched` says no better
   * answer is coming this launch.
   */
  it("given the GET is still in flight > not fetched", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    await hydrateAppChromeCache();
    void fetchAppChrome(
      API,
      vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch,
      "TH",
    );
    expect(currentAppChromeStatus("TH", "ios").fetched).toBe(false);
  });

  it("given an offline fresh install > fetched and settled on the seed", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    setAppChromeCacheStoreForTests(memoryStore());
    await hydrateAppChromeCache();
    await fetchAppChrome(API, offline(), "TH");
    const status = currentAppChromeStatus("TH", "ios");
    expect(status.fetched).toBe(true);
    expect(status.settled).toBe(true);
    expect(status.source).toBe("seed");
    // Without Launch V2 the seed is the compiled default: onboarding off.
    expect(status.chrome.features.onboarding).toBe("hidden");
  });

  it("given the GET failed before the device cache was read > not fetched yet: a persisted answer may still land", async () => {
    setAppChromeCacheStoreForTests(
      memoryStore(
        persisted({ TH: { market: "TH", features: { welcome_v2: "live" } } }),
      ),
    );
    await fetchAppChrome(API, offline(), "TH");
    expect(currentAppChromeStatus("TH", "ios").fetched).toBe(false);
    await hydrateAppChromeCache();
    const status = currentAppChromeStatus("TH", "ios");
    expect(status.fetched).toBe(true);
    expect(status.source).toBe("persisted");
    expect(status.chrome.features.welcome_v2).toBe("live");
  });

  it("given a successful GET > fetched, from the network", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    await hydrateAppChromeCache();
    await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { onboarding: "live" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    expect(currentAppChromeStatus("TH", "ios")).toMatchObject({
      fetched: true,
      settled: true,
      source: "network",
    });
  });
});

describe("a device cache read that never answers", () => {
  /*
   * The onboarding gate has no cap of its own: it relies on a resolved GET
   * always settling. Waiting for the device read must be bounded too.
   */
  it("given the read hangs and the GET failed > settles on the seed once the read budget runs out", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    setAppChromeCacheStoreForTests({
      getItem: () => new Promise<string | null>(() => {}),
      setItem: async () => {},
    });
    void hydrateAppChromeCache();
    await fetchAppChrome(API, offline(), "TH");
    expect(currentAppChromeStatus("TH", "ios").settled).toBe(false);
    await vi.advanceTimersByTimeAsync(APP_CHROME_HYDRATION_BUDGET_MS);
    expect(currentAppChromeStatus("TH", "ios")).toMatchObject({
      settled: true,
      fetched: true,
      source: "seed",
    });
  });

  it("given a slow read that lands after the budget, before the GET > never latches the seed's live onboarding over a persisted admin 'hidden'", async () => {
    // Launch V2 on (beforeEach): a fresh-install seed would say onboarding
    // "live". This device has a persisted "hidden" that is merely slow to read.
    vi.useFakeTimers();
    const store = memoryStore(
      persisted({ TH: { market: "TH", features: { onboarding: "hidden" } } }),
    );
    setAppChromeCacheStoreForTests({
      getItem: (key: string) =>
        new Promise<string | null>((resolve) => {
          setTimeout(() => resolve(store.data.get(key) ?? null), 1_200);
        }),
      setItem: async () => {},
    });
    const seen: ReturnType<typeof currentAppChromeStatus>[] = [];
    const record = () => seen.push(currentAppChromeStatus("TH", "ios"));
    subscribeAppChrome("TH", record);
    void hydrateAppChromeCache();
    // The GET is still in flight when the read lands.
    void fetchAppChrome(
      API,
      vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch,
      "TH",
    );
    record();

    await vi.advanceTimersByTimeAsync(APP_CHROME_HYDRATION_BUDGET_MS);
    record();
    // Budget spent, read not in, GET not resolved: nothing is decidable yet.
    expect(currentAppChromeStatus("TH", "ios").settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1_200 - APP_CHROME_HYDRATION_BUDGET_MS);
    record();
    expect(currentAppChromeStatus("TH", "ios")).toMatchObject({
      settled: true,
      source: "persisted",
    });
    expect(currentAppChromeStatus("TH", "ios").chrome.features.onboarding).toBe(
      "hidden",
    );
    const latchedLive = seen.filter(
      (status) => status.settled && status.chrome.features.onboarding === "live",
    );
    expect(latchedLive).toEqual([]);
  });

  it("given the read hangs past the budget and the GET is still in flight > not settled until the GET resolves", async () => {
    vi.useFakeTimers();
    setAppChromeCacheStoreForTests({
      getItem: () => new Promise<string | null>(() => {}),
      setItem: async () => {},
    });
    void hydrateAppChromeCache();
    const response = deferred<Response>();
    void fetchAppChrome(
      API,
      vi.fn(() => response.promise) as unknown as typeof fetch,
      "TH",
    );
    await vi.advanceTimersByTimeAsync(APP_CHROME_HYDRATION_BUDGET_MS);
    expect(currentAppChromeStatus("TH", "ios").settled).toBe(false);
    response.resolve(okResponse({ market: "TH", features: { onboarding: "live" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(currentAppChromeStatus("TH", "ios")).toMatchObject({
      settled: true,
      fetched: true,
      source: "network",
    });
  });

  it("keeps the read budget inside the onboarding wait", () => {
    expect(APP_CHROME_HYDRATION_BUDGET_MS).toBeLessThan(1_500);
  });
});
