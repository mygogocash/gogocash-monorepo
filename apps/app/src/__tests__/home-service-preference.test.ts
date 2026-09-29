import { resolveAppChrome } from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HOME_SERVICE_SLOTS,
  isHomePinnableService,
  resolveCustomerServices,
  resolveHomeCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";
import {
  HOME_SERVICE_PREFERENCE_STORAGE_KEY,
  clearHomeServicePreference,
  getHomeServicePreference,
  hydrateHomeServicePreference,
  parseStoredHomeServicePreference,
  resetHomeServicePreferenceForTests,
  saveHomeServicePreference,
  setHomeServicePreferenceStoreForTests,
  type HomeServicePreferenceStore,
} from "@mobile/navigation/homeServicePreference";
import {
  canPinMoreServices,
  canUnpinService,
  movePinnedService,
  pinService,
  unpinService,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";

const chrome = resolveAppChrome([], "TH");
const ids = (services: readonly { id: string }[]) => services.map((s) => s.id);

/** Every service eligible: 11 ids including GoGoPass (membership). */
const everything = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "live", referral: "live" },
  },
  goLinkMode: "comingSoon",
  allowedProfileHrefs: ["/membership", "/gototrack", "/spend", "/credit-score"],
});
/** A narrower member: no Quest, GoLink hidden, no gated services. */
const narrow = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "hidden", referral: "hidden" },
  },
  goLinkMode: "hidden",
  allowedProfileHrefs: [],
});

describe("resolveHomeCustomerServices with a saved order", () => {
  it("keeps today's default exactly when there is no saved order", () => {
    for (const services of [everything, narrow]) {
      const byDefault = resolveHomeCustomerServices(services);
      expect(resolveHomeCustomerServices(services, undefined)).toEqual(
        byDefault,
      );
      expect(resolveHomeCustomerServices(services, null)).toEqual(byDefault);
      expect(resolveHomeCustomerServices(services, [])).toEqual(byDefault);
    }
  });

  it("follows the saved order, then More", () => {
    expect(
      ids(
        resolveHomeCustomerServices(everything, [
          "gototrack",
          "travel",
          "shop",
        ]),
      ),
    ).toEqual(["gototrack", "travel", "shop", "more"]);
  });

  it("drops unknown, ineligible, GoGoPass and More ids silently, and de-duplicates", () => {
    expect(
      ids(
        resolveHomeCustomerServices(narrow, [
          "spend", // not approved for this member
          "golink", // hidden in this market
          "membership", // never on Home
          "more",
          "not-a-service",
          "travel",
          "travel",
          "deals",
        ]),
      ),
    ).toEqual(["travel", "deals", "more"]);
  });

  it("caps at seven services, More still last", () => {
    const grid = resolveHomeCustomerServices(everything, [
      "referral",
      "credit-score",
      "spend",
      "gototrack",
      "golink",
      "favorite",
      "quest",
      "deals",
      "travel",
    ]);
    expect(grid).toHaveLength(HOME_SERVICE_SLOTS + 1);
    expect(ids(grid)).toEqual([
      "referral",
      "credit-score",
      "spend",
      "gototrack",
      "golink",
      "favorite",
      "quest",
      "more",
    ]);
  });

  it("falls back to the default when nothing saved is still eligible (never More alone)", () => {
    expect(resolveHomeCustomerServices(narrow, ["spend", "gototrack"])).toEqual(
      resolveHomeCustomerServices(narrow),
    );
  });

  it("returns the registry entries themselves (state and href unchanged)", () => {
    const [golink] = resolveHomeCustomerServices(everything, ["golink"]);
    expect(golink).toBe(everything.find((service) => service.id === "golink"));
    expect(golink.state).toBe("comingSoon");
  });

  it("Your services is Home's grid minus More", () => {
    expect(ids(yourServices(everything, ["spend", "shop"]))).toEqual([
      "spend",
      "shop",
    ]);
    expect(ids(yourServices(everything))).toEqual(
      ids(resolveHomeCustomerServices(everything)).filter(
        (id) => id !== "more",
      ),
    );
  });

  it("never pins GoGoPass or More", () => {
    expect(isHomePinnableService("membership")).toBe(false);
    expect(isHomePinnableService("more")).toBe(false);
    expect(isHomePinnableService("gototrack")).toBe(true);
  });
});

describe("Your services edits", () => {
  const seven = [
    "shop",
    "travel",
    "deals",
    "quest",
    "favorite",
    "golink",
    "gototrack",
  ];

  it("adds to the end, refusing duplicates, GoGoPass, More and an eighth service", () => {
    expect(pinService(["shop"], "spend")).toEqual(["shop", "spend"]);
    expect(pinService(["shop"], "shop")).toBeNull();
    expect(pinService(["shop"], "membership")).toBeNull();
    expect(pinService(["shop"], "more")).toBeNull();
    expect(canPinMoreServices(seven)).toBe(false);
    expect(pinService(seven, "spend")).toBeNull();
  });

  it("removes, but always keeps at least one", () => {
    expect(unpinService(["shop", "travel"], "shop")).toEqual(["travel"]);
    expect(canUnpinService(["travel"])).toBe(false);
    expect(unpinService(["travel"], "travel")).toBeNull();
    expect(unpinService(["travel", "shop"], "spend")).toBeNull();
  });

  it("moves one step, refusing to move past either end", () => {
    expect(movePinnedService(["a", "b", "c"], "b", "up")).toEqual([
      "b",
      "a",
      "c",
    ]);
    expect(movePinnedService(["a", "b", "c"], "b", "down")).toEqual([
      "a",
      "c",
      "b",
    ]);
    expect(movePinnedService(["a", "b", "c"], "a", "up")).toBeNull();
    expect(movePinnedService(["a", "b", "c"], "c", "down")).toBeNull();
    expect(movePinnedService(["a", "b"], "x", "up")).toBeNull();
  });
});

describe("parseStoredHomeServicePreference", () => {
  it("keeps an ordered, de-duplicated list of service ids", () => {
    expect(
      parseStoredHomeServicePreference('["travel","shop","travel"]'),
    ).toEqual(["travel", "shop"]);
  });

  it("reads missing, corrupt, non-array and empty values as no saved order", () => {
    expect(parseStoredHomeServicePreference(null)).toBeNull();
    expect(parseStoredHomeServicePreference(undefined)).toBeNull();
    expect(parseStoredHomeServicePreference("")).toBeNull();
    expect(parseStoredHomeServicePreference("{not json")).toBeNull();
    expect(parseStoredHomeServicePreference('{"ids":["shop"]}')).toBeNull();
    expect(parseStoredHomeServicePreference("[]")).toBeNull();
    expect(parseStoredHomeServicePreference("[1, null, {}]")).toBeNull();
  });

  it("drops entries that are not plausible service ids and bounds the list", () => {
    expect(
      parseStoredHomeServicePreference(
        JSON.stringify(["shop", "<script>", "", 7, "x".repeat(65)]),
      ),
    ).toEqual(["shop"]);
    const many = Array.from({ length: 50 }, (_, index) => `svc-${index}`);
    expect(parseStoredHomeServicePreference(JSON.stringify(many))).toHaveLength(
      32,
    );
  });
});

describe("home service preference store", () => {
  function memoryStore(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    const store: HomeServicePreferenceStore & { data: Map<string, string> } = {
      data,
      getItem: vi.fn(async (key: string) => data.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        data.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        data.delete(key);
      }),
    };
    return store;
  }

  beforeEach(() => resetHomeServicePreferenceForTests());
  afterEach(() => {
    setHomeServicePreferenceStoreForTests(null);
    resetHomeServicePreferenceForTests();
  });

  it("restores a saved order after a cold start", async () => {
    const store = memoryStore({
      [HOME_SERVICE_PREFERENCE_STORAGE_KEY]: '["spend","shop"]',
    });
    setHomeServicePreferenceStoreForTests(store);
    await hydrateHomeServicePreference();
    expect(getHomeServicePreference()).toEqual(["spend", "shop"]);
  });

  it("saves under the versioned key and clears it on reset", async () => {
    const store = memoryStore();
    setHomeServicePreferenceStoreForTests(store);
    await saveHomeServicePreference(["travel", "shop"]);
    expect(store.data.get(HOME_SERVICE_PREFERENCE_STORAGE_KEY)).toBe(
      '["travel","shop"]',
    );
    expect(getHomeServicePreference()).toEqual(["travel", "shop"]);
    await clearHomeServicePreference();
    expect(store.data.has(HOME_SERVICE_PREFERENCE_STORAGE_KEY)).toBe(false);
    expect(getHomeServicePreference()).toBeNull();
  });

  it("treats a corrupt stored value as no saved order", async () => {
    setHomeServicePreferenceStoreForTests(
      memoryStore({ [HOME_SERVICE_PREFERENCE_STORAGE_KEY]: "][" }),
    );
    await hydrateHomeServicePreference();
    expect(getHomeServicePreference()).toBeNull();
  });

  it("survives a store that throws on read and on write", async () => {
    const broken: HomeServicePreferenceStore = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => Promise.reject(new Error("QuotaExceeded")),
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    setHomeServicePreferenceStoreForTests(broken);
    await expect(hydrateHomeServicePreference()).resolves.toBeUndefined();
    expect(getHomeServicePreference()).toBeNull();
    await expect(saveHomeServicePreference(["deals"])).resolves.toBeUndefined();
    // The order still holds for this session.
    expect(getHomeServicePreference()).toEqual(["deals"]);
    await expect(clearHomeServicePreference()).resolves.toBeUndefined();
    expect(getHomeServicePreference()).toBeNull();
  });

  it("keeps a change made before the store finished reading", async () => {
    let release: (value: string | null) => void = () => {};
    const slow: HomeServicePreferenceStore = {
      getItem: () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    setHomeServicePreferenceStoreForTests(slow);
    const hydrating = hydrateHomeServicePreference();
    await saveHomeServicePreference(["quest"]);
    // Let the pending read settle with an older order.
    await Promise.resolve();
    release('["shop"]');
    await hydrating;
    expect(getHomeServicePreference()).toEqual(["quest"]);
  });

  it("saving an empty list is a reset, not an empty Home", async () => {
    const store = memoryStore({
      [HOME_SERVICE_PREFERENCE_STORAGE_KEY]: '["shop"]',
    });
    setHomeServicePreferenceStoreForTests(store);
    await saveHomeServicePreference([]);
    expect(getHomeServicePreference()).toBeNull();
    expect(store.data.has(HOME_SERVICE_PREFERENCE_STORAGE_KEY)).toBe(false);
  });
});
