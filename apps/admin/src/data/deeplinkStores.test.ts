import { describe, expect, it } from "vitest";

import {
  DEEPLINK_STORE_OPTIONS,
  extractDeeplinkStoreIds,
  isPlausibleDeeplinkStoreId,
  mergeDeeplinkStoreOptions,
} from "./deeplinkStores";

// The curated list is a hand-maintained snapshot, so advertisers added on the
// network were unselectable and silently keyword-guessed to `global`. These cover
// deriving the live set from our own brand deeplinks plus accepting a custom id.
describe("extractDeeplinkStoreIds", () => {
  it("reads the store= param out of brand app deeplinks and dedupes", () => {
    expect(
      extractDeeplinkStoreIds([
        "https://gogocash.app/open/offer/shopee?bestRate=5&store=shopee_cps",
        "https://gogocash.app/open/offer/klook?bestRate=7&store=klook_travel",
        "https://gogocash.app/open/offer/shopee2?store=shopee_cps",
      ]),
    ).toEqual(["klook_travel", "shopee_cps"]);
  });

  it("ignores deeplinks with no store param (the `global` case omits it)", () => {
    expect(
      extractDeeplinkStoreIds([
        "https://gogocash.app/open/offer/x?bestRate=2&currency=THB",
      ]),
    ).toEqual([]);
  });

  it("tolerates empty, null and non-URL values without throwing", () => {
    expect(
      extractDeeplinkStoreIds(["", null, undefined, "not-a-url", "   "]),
    ).toEqual([]);
  });

  it("rejects a store value that would corrupt the query string", () => {
    expect(
      extractDeeplinkStoreIds([
        "https://gogocash.app/open/offer/x?store=" +
          encodeURIComponent("bad id&injected=1"),
      ]),
    ).toEqual([]);
  });
});

describe("isPlausibleDeeplinkStoreId", () => {
  it.each(["shopee_cps", "klook-travel", "agoda.th", "a", "Store_1"])(
    "accepts the slug-shaped id %s",
    (id) => {
      expect(isPlausibleDeeplinkStoreId(id)).toBe(true);
    },
  );

  it.each(["", "  ", "has space", "amp&ersand", "eq=uals", "q?mark", "#hash"])(
    "rejects %s",
    (id) => {
      expect(isPlausibleDeeplinkStoreId(id)).toBe(false);
    },
  );
});

describe("mergeDeeplinkStoreOptions", () => {
  it("keeps every curated option first, with its human label", () => {
    const merged = mergeDeeplinkStoreOptions({});
    expect(merged.slice(0, DEEPLINK_STORE_OPTIONS.length)).toEqual(
      DEEPLINK_STORE_OPTIONS,
    );
  });

  it("appends ids discovered in our brand deeplinks, marked as in use", () => {
    const merged = mergeDeeplinkStoreOptions({
      derivedIds: ["klook_travel"],
    });
    expect(merged).toContainEqual({
      id: "klook_travel",
      label: "klook_travel (in use)",
    });
  });

  it("does not duplicate an id that is already curated", () => {
    const merged = mergeDeeplinkStoreOptions({
      currentId: "shopee_cps",
      derivedIds: ["shopee_cps"],
    });
    expect(merged.filter((o) => o.id === "shopee_cps")).toHaveLength(1);
  });

  it("always includes the saved value so it never renders as Default / other", () => {
    const merged = mergeDeeplinkStoreOptions({
      currentId: "brand_new_advertiser",
    });
    expect(merged).toContainEqual({
      id: "brand_new_advertiser",
      label: "brand_new_advertiser (saved)",
    });
  });

  it("drops a saved value that is not slug-shaped", () => {
    const merged = mergeDeeplinkStoreOptions({ currentId: "bad id&x=1" });
    expect(merged).toEqual(DEEPLINK_STORE_OPTIONS);
  });
});
