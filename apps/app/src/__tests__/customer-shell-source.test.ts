import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { CustomerShell } from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  resetMobileSessionSnapshotCacheForTests,
  writeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import {
  fetchLaunchCustomerShell,
  readLaunchReturningMarker,
} from "@mobile/navigation/CustomerShellProvider";
import { resetAppChromeCacheForTests } from "@mobile/navigation/appChrome";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
} from "@mobile/onboarding/onboardingSeen";

import {
  CUSTOMER_SHELL_LAUNCH_HOLD_MS,
  CUSTOMER_SHELL_STORAGE_KEY,
  createCustomerShellLaunchSource,
  parseStoredCustomerShells,
  resolveLaunchCustomerShellVariant,
  resolveShellLaunchHold,
  type CustomerShellLaunchDeps,
  type CustomerShellStore,
} from "@mobile/navigation/customerShellVariant";

/*
 * Welcome & Get started D2 (owner 2026-09-27): the shell a market opens on is
 * the app-chrome `customer.shell` cell, which answers before analytics
 * consent. PostHog's `customer-shell-v2` flag stays for consented experiments
 * only, and anything missing or unknown means the shipped legacy shell.
 */

describe("launch shell precedence", () => {
  it("opens v2 when the market's chrome says v2, without asking PostHog", () => {
    const readExperiment = vi.fn(() => "legacy");
    expect(
      resolveLaunchCustomerShellVariant({
        previewV2: false,
        chromeShell: "v2",
        storedShell: null,
        readExperiment,
      }),
    ).toBe("v2");
    // Asking would log a $feature_flag_called exposure for a member the
    // experiment never assigned.
    expect(readExperiment).not.toHaveBeenCalled();
  });

  it("uses the answer remembered from an earlier launch while this launch's chrome is still loading", () => {
    const readExperiment = vi.fn(() => "legacy");
    expect(
      resolveLaunchCustomerShellVariant({
        previewV2: false,
        chromeShell: null,
        storedShell: "v2",
        readExperiment,
      }),
    ).toBe("v2");
    expect(readExperiment).not.toHaveBeenCalled();
  });

  it("lets a fresh legacy answer override a remembered v2 (the market was switched back)", () => {
    expect(
      resolveLaunchCustomerShellVariant({
        previewV2: false,
        chromeShell: "legacy",
        storedShell: "v2",
        readExperiment: () => undefined,
      }),
    ).toBe("legacy");
  });

  it("falls through to the consented PostHog experiment when the market is legacy", () => {
    expect(
      resolveLaunchCustomerShellVariant({
        previewV2: false,
        chromeShell: "legacy",
        storedShell: null,
        readExperiment: () => "v2",
      }),
    ).toBe("v2");
  });

  it.each([undefined, null, "V2", "enabled", true, {}])(
    "keeps legacy with no market answer and an unusable experiment value (%s)",
    (experiment) => {
      expect(
        resolveLaunchCustomerShellVariant({
          previewV2: false,
          chromeShell: null,
          storedShell: null,
          readExperiment: () => experiment,
        }),
      ).toBe("legacy");
    },
  );

  it("honours the dev preview override first", () => {
    expect(
      resolveLaunchCustomerShellVariant({
        previewV2: true,
        chromeShell: "legacy",
        storedShell: null,
        readExperiment: () => "legacy",
      }),
    ).toBe("v2");
  });
});

describe("remembered shell answers", () => {
  it.each([null, undefined, "", "v2", "{", "[]", "42", JSON.stringify(["v2"])])(
    "reads unusable storage (%s) as nothing remembered",
    (raw) => {
      expect(parseStoredCustomerShells(raw)).toEqual({});
    },
  );

  it("keeps only two-letter markets with a known shell", () => {
    expect(
      parseStoredCustomerShells(
        JSON.stringify({ TH: "v2", vn: "legacy", PH: "V2", LAO: "v2", LA: 1 }),
      ),
    ).toEqual({ TH: "v2", VN: "legacy" });
  });
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolveFn = res;
  });
  return { promise, resolve: resolveFn };
}

function memoryStore(initial: Record<string, string> = {}): CustomerShellStore & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function harness(overrides: Partial<CustomerShellLaunchDeps> = {}) {
  const store = memoryStore();
  const fetches: Array<{ market: string; answer: Deferred<CustomerShell | undefined> }> = [];
  const readExperiment = vi.fn((): unknown => "legacy");
  let sessionMarket: string | null = null;
  const timers: Array<() => void> = [];
  const deps: CustomerShellLaunchDeps = {
    fetchShell: (market) => {
      const answer = deferred<CustomerShell | undefined>();
      fetches.push({ market, answer });
      return answer.promise;
    },
    store: async () => store,
    readReturningMarker: async () => false,
    readRegionPick: async () => null,
    detectRegion: () => "TH",
    readSessionMarket: () => sessionMarket,
    resolveMarket: (session, region) => (session ?? region).toUpperCase(),
    readExperiment,
    setTimer: (callback) => {
      timers.push(callback);
    },
    ...overrides,
  };
  const source = createCustomerShellLaunchSource(deps);
  return {
    source,
    store,
    fetches,
    readExperiment,
    setSessionMarket: (market: string | null) => {
      sessionMarket = market;
    },
    fireHoldTimer: () => {
      for (const timer of timers.splice(0)) timer();
    },
  };
}

describe("launch shell source", () => {
  it("reads the market's chrome before PostHog on a first launch", async () => {
    const h = harness();
    h.source.start();
    await flush();
    expect(h.fetches.map((f) => f.market)).toEqual(["TH"]);
    h.fetches[0]?.answer.resolve("v2");
    await flush();
    expect(h.source.resolve({ previewV2: false })).toBe("v2");
    expect(h.readExperiment).not.toHaveBeenCalled();
  });

  it("falls back to legacy when the chrome fetch fails and nothing is remembered", async () => {
    const h = harness();
    h.source.start();
    await flush();
    h.fetches[0]?.answer.resolve(undefined);
    await flush();
    expect(h.source.resolve({ previewV2: false })).toBe("legacy");
  });

  it("remembers the market's answer for the next launch", async () => {
    const h = harness();
    h.source.start();
    await flush();
    h.fetches[0]?.answer.resolve("v2");
    await flush();
    expect(parseStoredCustomerShells(h.store.data.get(CUSTOMER_SHELL_STORAGE_KEY))).toEqual({
      TH: "v2",
    });
  });

  it("uses the remembered answer when this launch's chrome has not answered yet", async () => {
    const h = harness({
      store: async () =>
        memoryStore({ [CUSTOMER_SHELL_STORAGE_KEY]: JSON.stringify({ TH: "v2" }) }),
    });
    h.source.start();
    await flush();
    // The fetch is still in flight.
    expect(h.source.resolve({ previewV2: false })).toBe("v2");
    expect(h.readExperiment).not.toHaveBeenCalled();
  });

  it("never lets another market's remembered answer leak into this one", async () => {
    const h = harness({
      store: async () =>
        memoryStore({ [CUSTOMER_SHELL_STORAGE_KEY]: JSON.stringify({ VN: "v2" }) }),
    });
    h.source.start();
    await flush();
    expect(h.source.resolve({ previewV2: false })).toBe("legacy");
  });

  it("prefers the signed-in member's market over the device region", async () => {
    const h = harness();
    h.setSessionMarket("PH");
    h.source.start();
    await flush();
    expect(h.fetches.map((f) => f.market)).toEqual(["PH"]);
  });

  it("starts once however many times it is asked to", async () => {
    const h = harness();
    h.source.start();
    h.source.start();
    await flush();
    expect(h.fetches).toHaveLength(1);
  });

  it("settles on the chrome answer, on a remembered answer, or when the hold budget runs out", async () => {
    const answered = harness();
    answered.source.start();
    await flush();
    expect(answered.source.settled()).toBe(false);
    answered.fetches[0]?.answer.resolve("legacy");
    await flush();
    expect(answered.source.settled()).toBe(true);

    const remembered = harness({
      store: async () =>
        memoryStore({ [CUSTOMER_SHELL_STORAGE_KEY]: JSON.stringify({ TH: "legacy" }) }),
    });
    remembered.source.start();
    await flush();
    expect(remembered.source.settled()).toBe(true);

    const slow = harness();
    const listener = vi.fn();
    slow.source.subscribe(listener);
    slow.source.start();
    await flush();
    expect(slow.source.settled()).toBe(false);
    slow.fireHoldTimer();
    expect(slow.source.settled()).toBe(true);
    expect(listener).toHaveBeenCalled();
  });

  it("keeps the hold budget short", () => {
    expect(CUSTOMER_SHELL_LAUNCH_HOLD_MS).toBeLessThanOrEqual(2_500);
  });

  it("survives storage that throws on every call", async () => {
    const h = harness({
      store: async () => ({
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      }),
      readRegionPick: async () => {
        throw new Error("blocked");
      },
    });
    h.source.start();
    await flush();
    h.fetches[0]?.answer.resolve("v2");
    await flush();
    expect(h.source.resolve({ previewV2: false })).toBe("v2");
  });
});

describe("CustomerShellProvider wiring (source-pinned)", () => {
  const provider = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../navigation/CustomerShellProvider.tsx",
    ),
    "utf8",
  );

  it("resolves through the launch source, not PostHog alone", () => {
    expect(provider).toContain("createCustomerShellLaunchSource");
    expect(provider).toContain(".resolve(");
    // PostHog is only the experiment fallback handed to the source.
    expect(provider).toContain("readExperiment: readExperimentShell");
    expect(provider).toContain('getUiFlag("customer-shell-v2", "legacy", ["legacy", "v2"])');
  });

  it("reads the market chrome through the shared app-chrome fetch", () => {
    expect(provider).toContain("fetchAppChrome");
    expect(provider).toContain("customer.shell");
  });
});

describe("market chrome → launch shell, end to end through the parser", () => {
  /*
   * The provider reads `customer.shell` from the parsed app-chrome. If the
   * parser dropped the cell, every market would open legacy whatever the admin
   * set — the bug this pins.
   */
  const API = "https://api-staging.gogocash.co";
  const chromeResponse = (payload: unknown) =>
    vi.fn(async () =>
      ({ ok: true, status: 200, json: async () => payload }) as unknown as Response,
    ) as unknown as typeof fetch;

  afterEach(() => {
    resetAppChromeCacheForTests();
  });

  it("given the market's chrome says v2 > then the provider's fetch answers v2", async () => {
    await expect(
      fetchLaunchCustomerShell(
        "TH",
        chromeResponse({ market: "TH", customer: { shell: "v2" } }),
        API,
      ),
    ).resolves.toBe("v2");
  });

  it("given a v2 payload > then the launch resolves to the v2 shell without asking PostHog", async () => {
    const fetchImpl = chromeResponse({
      market: "TH",
      bottom_nav_4: "quest",
      features: { onboarding: "live", welcome_v2: "live" },
      customer: { shell: "v2" },
    });
    const h = harness({
      fetchShell: (market) => fetchLaunchCustomerShell(market, fetchImpl, API),
    });
    h.source.start();
    await vi.waitFor(() => expect(h.source.settled()).toBe(true));
    expect(h.source.resolve({ previewV2: false })).toBe("v2");
    expect(h.readExperiment).not.toHaveBeenCalled();
  });

  it("given the chrome is unreachable and nothing was seen > then there is no market answer", async () => {
    const failing = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(fetchLaunchCustomerShell("TH", failing, API)).resolves.toBeUndefined();
  });
});

describe("launch shell hold: does launch 1 wait for the market's shell?", () => {
  /*
   * Launch 1 on a fresh install must open on the market's shell, but a
   * returning member must never wait for the network, with or without the
   * Launch V2 overlay (it covers members too, and holding under it still
   * delays appReady). Only a device that has never remembered a shell answer
   * holds, at most CUSTOMER_SHELL_LAUNCH_HOLD_MS (the source settles when the
   * budget ends); under the overlay that wait is hidden.
   */
  const base = {
    platform: "android",
    settled: false,
    remembered: false as boolean | null,
  };

  it("fresh install (nothing remembered) > holds until settled", () => {
    expect(resolveShellLaunchHold(base)).toBe(true);
    expect(resolveShellLaunchHold({ ...base, settled: true })).toBe(false);
  });

  it("device store not read yet > holds (a local read, bounded by the budget)", () => {
    expect(resolveShellLaunchHold({ ...base, remembered: null })).toBe(true);
  });

  it("returning launch (an answer or a returning marker remembered) > never waits for the network", () => {
    // Launch V2 covers members too (Sink In): an existing member must not
    // wait up to CUSTOMER_SHELL_LAUNCH_HOLD_MS before appReady.
    expect(resolveShellLaunchHold({ ...base, remembered: true })).toBe(false);
  });

  it("web > never holds (no splash; desktop is always legacy)", () => {
    expect(
      resolveShellLaunchHold({ ...base, platform: "web", remembered: null }),
    ).toBe(false);
  });
});

describe("launch shell source: remembered answers", () => {
  it("is unknown until the device store is read, then says whether anything was remembered", async () => {
    const fresh = harness();
    expect(fresh.source.remembered()).toBeNull();
    fresh.source.start();
    await flush();
    expect(fresh.source.remembered()).toBe(false);

    const returning = harness({
      store: async () =>
        memoryStore({ [CUSTOMER_SHELL_STORAGE_KEY]: JSON.stringify({ VN: "legacy" }) }),
    });
    returning.source.start();
    await flush();
    // Another market's answer still means this device has launched before.
    expect(returning.source.remembered()).toBe(true);
  });

  it("tells subscribers when the store read lands, even if settled did not change", async () => {
    const h = harness();
    const listener = vi.fn();
    h.source.subscribe(listener);
    h.source.start();
    await flush();
    expect(h.source.settled()).toBe(false);
    expect(listener).toHaveBeenCalled();
  });
});

describe("AppProviders wiring (source-pinned)", () => {
  const providers = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../providers/AppProviders.tsx",
    ),
    "utf8",
  );

  it("folds the shell hold into the readiness the routed tree, the shell and the overlay share", () => {
    expect(providers).toContain("useCustomerShellLaunchHold(");
    expect(providers).toMatch(/const appReady =[^;]*!shellHold/);
    expect(providers).toContain("<CustomerShellProvider ready={appReady}>");
    expect(providers).toMatch(/<LaunchOverlay\s+appReady=\{appReady\}/);
  });
});

describe("launch shell source: a device that launched before this update", () => {
  /*
   * The shell store key is new in this update, so every existing member's
   * first launch after it has nothing remembered. Without another marker the
   * launch would hold the splash for the network like a fresh install. A
   * device that already finished the intro, or has a session, is returning.
   */
  it("given nothing remembered but a returning marker > remembered, so the launch never holds", async () => {
    const h = harness({ readReturningMarker: async () => true });
    h.source.start();
    await flush();
    expect(h.source.remembered()).toBe(true);
    expect(
      resolveShellLaunchHold({
        platform: "android",
        settled: h.source.settled(),
        remembered: h.source.remembered(),
      }),
    ).toBe(false);
  });

  it("given no marker and nothing remembered > still a fresh install", async () => {
    const h = harness({ readReturningMarker: async () => false });
    h.source.start();
    await flush();
    expect(h.source.remembered()).toBe(false);
  });

  it("given a marker read that throws > treated as a fresh install, never a crash", async () => {
    const h = harness({
      readReturningMarker: async () => {
        throw new Error("blocked");
      },
    });
    h.source.start();
    await flush();
    expect(h.source.remembered()).toBe(false);
  });

  it("given the marker lands after the store read > remembered flips and subscribers hear it", async () => {
    const marker = deferred<boolean>();
    const h = harness({ readReturningMarker: () => marker.promise });
    const listener = vi.fn();
    h.source.subscribe(listener);
    h.source.start();
    await flush();
    expect(h.source.remembered()).toBe(false);
    listener.mockClear();
    marker.resolve(true);
    await flush();
    expect(h.source.remembered()).toBe(true);
    expect(listener).toHaveBeenCalled();
  });

  it("never waits on the marker to ask the market's chrome", async () => {
    const h = harness({ readReturningMarker: () => new Promise<boolean>(() => {}) });
    h.source.start();
    await flush();
    expect(h.fetches.map((f) => f.market)).toEqual(["TH"]);
    expect(h.source.remembered()).toBe(false);
  });

  it("the marker does not settle the launch: the shell answer (or the budget) still does", async () => {
    const h = harness({ readReturningMarker: async () => true });
    h.source.start();
    await flush();
    expect(h.source.settled()).toBe(false);
  });
});

describe("readLaunchReturningMarker: existing readers, no new storage key", () => {
  function seenStore(seen: boolean) {
    const data = new Map<string, string>(
      seen ? [[ONBOARDING_SEEN_STORAGE_KEY, "1"]] : [],
    );
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  }

  afterEach(() => {
    setOnboardingSeenStoreForTests(null);
    resetMobileSessionSnapshotCacheForTests();
  });

  it("given the device already finished the intro > returning", async () => {
    setOnboardingSeenStoreForTests(seenStore(true));
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    await expect(readLaunchReturningMarker()).resolves.toBe(true);
  });

  it("given a cached session snapshot > returning", async () => {
    setOnboardingSeenStoreForTests(seenStore(false));
    resetMobileSessionSnapshotCacheForTests({ hydrated: true });
    writeMobileSessionSnapshotCache({ access_token: "token" });
    await expect(readLaunchReturningMarker()).resolves.toBe(true);
  });

  it("given neither > not returning", async () => {
    setOnboardingSeenStoreForTests(seenStore(false));
    resetMobileSessionSnapshotCacheForTests({ hydrated: true });
    writeMobileSessionSnapshotCache(null);
    await expect(readLaunchReturningMarker()).resolves.toBe(false);
  });

  it("given the session store has not been read yet > answers once it is (native cold start)", async () => {
    setOnboardingSeenStoreForTests(seenStore(false));
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    let answer: boolean | undefined;
    void readLaunchReturningMarker().then((value) => {
      answer = value;
    });
    await flush();
    expect(answer).toBeUndefined();
    writeMobileSessionSnapshotCache({ access_token: "token" });
    await flush();
    expect(answer).toBe(true);
  });
});

describe("CustomerShellProvider wiring: returning marker (source-pinned)", () => {
  const provider = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../navigation/CustomerShellProvider.tsx",
    ),
    "utf8",
  );

  it("hands the launch source the existing-marker reader", () => {
    expect(provider).toContain("readReturningMarker: readLaunchReturningMarker");
    expect(provider).toContain("readOnboardingSeen");
    expect(provider).toContain("readMobileSessionSnapshotCache");
  });
});
