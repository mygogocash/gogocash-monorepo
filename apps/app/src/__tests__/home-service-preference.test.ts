import { resolveAppChrome } from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HOME_SERVICE_SLOTS,
  isHomePinnableService,
  resolveCustomerServices,
  resolveHomeCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";
import {
  activateHomeServicePreferenceOwner,
  clearHomeServicePreference,
  getHomeServicePreference,
  homeServicePreferenceStorageKey,
  parseStoredHomeServicePreference,
  resetHomeServicePreferenceForTests,
  resolveHomeServicePreferenceOwner,
  saveHomeServicePreference,
  setHomeServicePreferenceStoreForTests,
  type HomeServicePreferenceStore,
} from "@mobile/navigation/homeServicePreference";
import {
  canPinMoreServices,
  canUnpinService,
  keepIneligiblePins,
  movePinnedService,
  pinService,
  unpinService,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";

const chrome = resolveAppChrome([], "TH");
const ids = (services: readonly { id: string }[]) => services.map((s) => s.id);

/** Every service eligible: 10 ids including GoGoPass (membership). */
const everything = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "live", referral: "live" },
  },
  goLinkMode: "comingSoon",
  allowedProfileHrefs: ["/membership", "/gototrack", "/credit-score"],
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
          "credit-score", // not approved for this member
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
      "shop",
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
      "shop",
      "gototrack",
      "golink",
      "favorite",
      "quest",
      "more",
    ]);
  });

  it("falls back to the default when nothing saved is still eligible (never More alone)", () => {
    expect(resolveHomeCustomerServices(narrow, ["credit-score", "gototrack"])).toEqual(
      resolveHomeCustomerServices(narrow),
    );
  });

  it("returns the registry entries themselves (state and href unchanged)", () => {
    const [golink] = resolveHomeCustomerServices(everything, ["golink"]);
    expect(golink).toBe(everything.find((service) => service.id === "golink"));
    expect(golink.state).toBe("comingSoon");
  });

  it("Your services is Home's grid minus More", () => {
    expect(ids(yourServices(everything, ["credit-score", "shop"]))).toEqual([
      "credit-score",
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
    expect(pinService(["shop"], "credit-score")).toEqual(["shop", "credit-score"]);
    expect(pinService(["shop"], "shop")).toBeNull();
    expect(pinService(["shop"], "membership")).toBeNull();
    expect(pinService(["shop"], "more")).toBeNull();
    expect(canPinMoreServices(seven)).toBe(false);
    expect(pinService(seven, "credit-score")).toBeNull();
  });

  it("removes, but always keeps at least one", () => {
    expect(unpinService(["shop", "travel"], "shop")).toEqual(["travel"]);
    expect(canUnpinService(["travel"])).toBe(false);
    expect(unpinService(["travel"], "travel")).toBeNull();
    expect(unpinService(["travel", "shop"], "credit-score")).toBeNull();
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

describe("keepIneligiblePins", () => {
  // `narrow` has no Quest, no Invite and no GoLink today.
  it("keeps a saved id that is not eligible now, in its old position", () => {
    const stored = ["quest", "travel", "referral", "shop"];
    // Move Shop up among what the member sees.
    expect(keepIneligiblePins(["shop", "travel"], stored, narrow)).toEqual([
      "quest",
      "shop",
      "referral",
      "travel",
    ]);
    // Add: new eligible ids go after every existing slot.
    expect(keepIneligiblePins(["travel", "shop", "deals"], stored, narrow)).toEqual([
      "quest",
      "travel",
      "referral",
      "shop",
      "deals",
    ]);
    // Remove: the ineligible ids stay; the eligible slots close up.
    expect(keepIneligiblePins(["shop"], stored, narrow)).toEqual([
      "quest",
      "shop",
      "referral",
    ]);
  });

  it("returns the edit unchanged when nothing was saved or everything is eligible", () => {
    expect(keepIneligiblePins(["shop", "travel"], null, narrow)).toEqual(["shop", "travel"]);
    expect(keepIneligiblePins(["shop", "travel"], [], narrow)).toEqual(["shop", "travel"]);
    expect(
      keepIneligiblePins(["travel", "shop"], ["shop", "travel"], everything),
    ).toEqual(["travel", "shop"]);
  });

  it("never keeps an unpinnable or duplicate id", () => {
    expect(
      keepIneligiblePins(["shop"], ["more", "membership", "quest", "quest", "shop"], narrow),
    ).toEqual(["quest", "shop"]);
  });

  it("lets Home show a kept service again once it is eligible", () => {
    const saved = keepIneligiblePins(["shop", "travel"], ["quest", "travel", "shop"], narrow);
    expect(ids(resolveHomeCustomerServices(narrow, saved))).toEqual(["shop", "travel", "more"]);
    expect(ids(resolveHomeCustomerServices(everything, saved))).toEqual([
      "quest",
      "shop",
      "travel",
      "more",
    ]);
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

  const KEY_A = homeServicePreferenceStorageKey("user-a");
  const KEY_B = homeServicePreferenceStorageKey("user-b");

  beforeEach(() => resetHomeServicePreferenceForTests());
  afterEach(() => {
    setHomeServicePreferenceStoreForTests(null);
    resetHomeServicePreferenceForTests();
  });

  it("restores a saved order after a cold start", async () => {
    const store = memoryStore({
      [KEY_A]: '["spend","shop"]',
    });
    setHomeServicePreferenceStoreForTests(store);
    await activateHomeServicePreferenceOwner("user-a");
    expect(getHomeServicePreference()).toEqual(["spend", "shop"]);
  });

  it("saves under the account's key and clears it on reset", async () => {
    const store = memoryStore();
    setHomeServicePreferenceStoreForTests(store);
    await activateHomeServicePreferenceOwner("user-a");
    await saveHomeServicePreference(["travel", "shop"]);
    expect(store.data.get(KEY_A)).toBe(
      '["travel","shop"]',
    );
    expect(getHomeServicePreference()).toEqual(["travel", "shop"]);
    await clearHomeServicePreference();
    expect(store.data.has(KEY_A)).toBe(false);
    expect(getHomeServicePreference()).toBeNull();
  });

  it("treats a corrupt stored value as no saved order", async () => {
    setHomeServicePreferenceStoreForTests(
      memoryStore({ [KEY_A]: "][" }),
    );
    await activateHomeServicePreferenceOwner("user-a");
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
    await expect(activateHomeServicePreferenceOwner("user-a")).resolves.toBeUndefined();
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
    const hydrating = activateHomeServicePreferenceOwner("user-a");
    await saveHomeServicePreference(["quest"]);
    // Let the pending read settle with an older order.
    await Promise.resolve();
    release('["shop"]');
    await hydrating;
    expect(getHomeServicePreference()).toEqual(["quest"]);
  });

  it("saving an empty list is a reset, not an empty Home", async () => {
    const store = memoryStore({
      [KEY_A]: '["shop"]',
    });
    setHomeServicePreferenceStoreForTests(store);
    await activateHomeServicePreferenceOwner("user-a");
    await saveHomeServicePreference([]);
    expect(getHomeServicePreference()).toBeNull();
    expect(store.data.has(KEY_A)).toBe(false);
  });

  it("keys the saved order by account, so another member on the device starts from the default", async () => {
    const store = memoryStore();
    setHomeServicePreferenceStoreForTests(store);
    await activateHomeServicePreferenceOwner("user-a");
    await saveHomeServicePreference(["spend", "shop"]);
    expect(store.data.get(KEY_A)).toBe('["spend","shop"]');

    await activateHomeServicePreferenceOwner("user-b");
    expect(getHomeServicePreference()).toBeNull();
    await saveHomeServicePreference(["travel"]);
    expect(store.data.get(KEY_B)).toBe('["travel"]');
    expect(store.data.get(KEY_A)).toBe('["spend","shop"]');

    await activateHomeServicePreferenceOwner("user-a");
    expect(getHomeServicePreference()).toEqual(["spend", "shop"]);
  });

  it("ignores the old device-wide value", async () => {
    setHomeServicePreferenceStoreForTests(
      memoryStore({ "gogocash.homeServices.v1": '["spend","shop"]' }),
    );
    await activateHomeServicePreferenceOwner("user-a");
    expect(getHomeServicePreference()).toBeNull();
  });

  it("signed out shows the default and writes nothing", async () => {
    const store = memoryStore({ [KEY_A]: '["spend"]' });
    setHomeServicePreferenceStoreForTests(store);
    await activateHomeServicePreferenceOwner("user-a");
    expect(getHomeServicePreference()).toEqual(["spend"]);

    await activateHomeServicePreferenceOwner(null);
    expect(getHomeServicePreference()).toBeNull();
    expect(store.getItem).toHaveBeenCalledTimes(1);
    await saveHomeServicePreference(["deals"]);
    await clearHomeServicePreference();
    expect(store.setItem).not.toHaveBeenCalled();
    expect(store.removeItem).not.toHaveBeenCalled();
    expect(store.data.get(KEY_A)).toBe('["spend"]');
  });

  it("drops a signed-out edit when a member signs in", async () => {
    setHomeServicePreferenceStoreForTests(memoryStore());
    await activateHomeServicePreferenceOwner(null);
    await saveHomeServicePreference(["deals"]);
    expect(getHomeServicePreference()).toEqual(["deals"]);
    await activateHomeServicePreferenceOwner("user-a");
    expect(getHomeServicePreference()).toBeNull();
  });

  it("never lands one account's read on another that signed in meanwhile", async () => {
    let releaseA: (value: string | null) => void = () => {};
    const store: HomeServicePreferenceStore = {
      getItem: (key) =>
        key === KEY_A
          ? new Promise<string | null>((resolve) => {
              releaseA = resolve;
            })
          : null,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    setHomeServicePreferenceStoreForTests(store);
    const readingA = activateHomeServicePreferenceOwner("user-a");
    await Promise.resolve();
    await activateHomeServicePreferenceOwner("user-b");
    releaseA('["spend"]');
    await readingA;
    expect(getHomeServicePreference()).toBeNull();
  });

  it("does not persist for an account id that cannot be a storage key", () => {
    expect(resolveHomeServicePreferenceOwner("64f0c2a1b2c3d4e5f6a7b8c9")).toBe(
      "64f0c2a1b2c3d4e5f6a7b8c9",
    );
    expect(resolveHomeServicePreferenceOwner(null)).toBeNull();
    expect(resolveHomeServicePreferenceOwner(undefined)).toBeNull();
    expect(resolveHomeServicePreferenceOwner("")).toBeNull();
    expect(resolveHomeServicePreferenceOwner("a/b")).toBeNull();
    expect(resolveHomeServicePreferenceOwner("x".repeat(129))).toBeNull();
    // The account scope's fallback for a session without an id (useStorageAccount).
    expect(resolveHomeServicePreferenceOwner("jwt-sub:firebase-uid_1")).toBe(
      "jwt-sub:firebase-uid_1",
    );
    expect(resolveHomeServicePreferenceOwner("jwt-sub:")).toBeNull();
    expect(resolveHomeServicePreferenceOwner("other:abc")).toBeNull();
  });
});
