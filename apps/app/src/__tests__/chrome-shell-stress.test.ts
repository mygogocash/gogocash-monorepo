import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APP_CHROME_CACHE_STORAGE_KEY,
  currentAppChromeStatus,
  fetchAppChrome,
  hydrateAppChromeCache,
  resetAppChromeCacheForTests,
  setAppChromeCacheStoreForTests,
  subscribeAppChrome,
} from "@mobile/navigation/appChrome";
import {
  CUSTOMER_SHELL_LAUNCH_HOLD_MS,
  createCustomerShellLaunchSource,
  resolveShellLaunchHold,
  type CustomerShellLaunchDeps,
} from "@mobile/navigation/customerShellVariant";

/*
 * Chrome and launch-shell resolution under a hostile network and a hostile
 * device: slow (3-8 s) answers, bursts of callers, every dependency failing
 * at once, and markers that land after the launch already decided. The
 * contract: nothing waits past its budget, one request per market, a late
 * answer never rewrites this launch, and nothing throws into the launch.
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

const ok = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;

/** A transport that answers after `ms` and ignores the abort signal. */
function slowTransport(ms: number, payload: unknown) {
  return vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(ok(payload)), ms);
      }),
  ) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetAppChromeCacheForTests();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "1");
});

afterEach(() => {
  vi.useRealTimers();
  setAppChromeCacheStoreForTests(null);
  resetAppChromeCacheForTests();
  vi.unstubAllEnvs();
});

describe("stress: slow /app-chrome (3-8 s)", () => {
  it.each([3_000, 8_000])(
    "a %i ms answer > every caller gets last-good at 2.5 s; the late answer is never stored or persisted",
    async (ms) => {
      const store = memoryStore();
      setAppChromeCacheStoreForTests(store);
      await hydrateAppChromeCache();
      const fetchImpl = slowTransport(ms, {
        market: "TH",
        features: { welcome_v2: "live" },
        customer: { shell: "v2" },
      });
      const calls = Promise.all(
        Array.from({ length: 5 }, () => fetchAppChrome(API, fetchImpl, "TH")),
      );
      await vi.advanceTimersByTimeAsync(2_500);
      await expect(calls).resolves.toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(currentAppChromeStatus("TH", "ios")).toMatchObject({
        source: "seed",
        settled: true,
        fetched: true,
      });

      await vi.advanceTimersByTimeAsync(ms);
      expect(currentAppChromeStatus("TH", "ios").source).toBe("seed");
      expect(store.data.has(APP_CHROME_CACHE_STORAGE_KEY)).toBe(false);
    },
  );

  it("a burst of callers across three markets inside one slow window > one request per market", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    const fetchImpl = slowTransport(4_000, { market: "TH", features: {} });
    const markets = ["TH", "vn", " PH ", "th", "VN", "ph"];
    const calls = Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        fetchAppChrome(API, fetchImpl, markets[i % markets.length]),
      ),
    );
    await vi.advanceTimersByTimeAsync(2_500);
    await calls;
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("every reader of the market hears the timeout exactly once", async () => {
    setAppChromeCacheStoreForTests(memoryStore());
    await hydrateAppChromeCache();
    const heard = vi.fn();
    const stop = subscribeAppChrome("TH", heard);
    void fetchAppChrome(API, slowTransport(6_000, {}), "TH");
    void fetchAppChrome(API, slowTransport(6_000, {}), "TH");
    await vi.advanceTimersByTimeAsync(2_500);
    expect(heard).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});

function shellDeps(
  overrides: Partial<CustomerShellLaunchDeps> = {},
): CustomerShellLaunchDeps {
  return {
    fetchShell: async () => undefined,
    store: async () => memoryStore(),
    readReturningMarker: async () => false,
    readRegionPick: async () => null,
    detectRegion: () => "TH",
    readSessionMarket: () => undefined,
    resolveMarket: (session, region) => (session ?? region).toUpperCase(),
    readExperiment: () => "legacy",
    setTimer: (callback, ms) => {
      setTimeout(callback, ms);
    },
    ...overrides,
  };
}

describe("stress: launch shell source with every dependency failing", () => {
  it("store, region pick, marker and chrome all throw > settles, never holds past the budget, resolves legacy", async () => {
    const source = createCustomerShellLaunchSource(
      shellDeps({
        fetchShell: async () => {
          throw new Error("offline");
        },
        store: async () => {
          throw new Error("no storage");
        },
        readRegionPick: async () => {
          throw new Error("corrupt");
        },
        readReturningMarker: async () => {
          throw new Error("secure store locked");
        },
        readExperiment: () => {
          throw new Error("posthog");
        },
      }),
    );
    source.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.settled()).toBe(true);
    expect(source.remembered()).toBe(false);
    expect(
      resolveShellLaunchHold({
        platform: "ios",
        settled: source.settled(),
        remembered: source.remembered(),
      }),
    ).toBe(false);
    // The experiment read throws: the provider's own fallback catches it.
    expect(() => source.resolve({ previewV2: false })).toThrow("posthog");
  });

  it("a store that never answers > the hold budget still settles the launch", async () => {
    const source = createCustomerShellLaunchSource(
      shellDeps({
        store: () => new Promise(() => {}),
        fetchShell: () => new Promise(() => {}),
      }),
    );
    source.start();
    await vi.advanceTimersByTimeAsync(CUSTOMER_SHELL_LAUNCH_HOLD_MS - 1);
    expect(source.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(source.settled()).toBe(true);
    expect(source.resolve({ previewV2: false })).toBe("legacy");
  });

  it("a returning marker that lands after the launch resolved > remembered flips once, the resolved shell never changes", async () => {
    let answerMarker: (value: boolean) => void = () => {};
    const source = createCustomerShellLaunchSource(
      shellDeps({
        readReturningMarker: () =>
          new Promise<boolean>((resolve) => {
            answerMarker = resolve;
          }),
        fetchShell: async () => "legacy",
      }),
    );
    const heard = vi.fn();
    source.subscribe(heard);
    source.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.remembered()).toBe(false);
    const variant = source.resolve({ previewV2: false });
    heard.mockClear();

    answerMarker(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.remembered()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(source.resolve({ previewV2: false })).toBe(variant);
  });

  it("start() called from every mount at once > one chrome ask, one timer", async () => {
    const fetchShell = vi.fn(async () => "v2" as const);
    const setTimer = vi.fn((callback: () => void, ms: number) => {
      setTimeout(callback, ms);
    });
    const source = createCustomerShellLaunchSource(
      shellDeps({ fetchShell, setTimer }),
    );
    for (let i = 0; i < 10; i += 1) source.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchShell).toHaveBeenCalledTimes(1);
    expect(setTimer).toHaveBeenCalledTimes(1);
    expect(source.resolve({ previewV2: false })).toBe("v2");
  });
});
