import { describe, expect, it } from "vitest";

import { DISCOVER_SAMPLES } from "@mobile/screens/guide/discover/discoverGuideModel";
import { filterSavedProducts, filterSavedStores, savedProducts, SAVED_TABS } from "@mobile/screens/guide/saved/savedGuideModel";

/*
 * รายการโปรด, layout A (owner picked 2026-10-11): three tabs in the owner's order
 * (brand > shop > product), a search over the tab in view, and saved products shown
 * newest first from their ids (the Discover samples until real products exist).
 */
const LIVE = [
  { brand: "AliExpress", cashback: "4.4%", href: "/shop/ali", id: "ali", logoUri: "", tint: "#000" },
  { brand: "Shein", cashback: "12.2%", href: "/shop/shein", id: "shein", logoUri: "", tint: "#000" },
];

describe("SAVED_TABS", () => {
  it("given the page > then brands, shops, then products, with their count words", () => {
    expect(SAVED_TABS.map((tab) => [tab.value, tab.label, tab.unit])).toEqual([
      ["brands", "Brands", "brands"],
      ["shops", "Shops", "shops"],
      ["products", "Items", "products"],
    ]);
  });
});

describe("savedProducts", () => {
  it("given saved ids, newest first > then their cards in that order, with the shop's live rate", () => {
    const products = savedProducts(["pack", "earbuds"], LIVE);

    expect(products.map((product) => product.id)).toEqual(["pack", "earbuds"]);
    expect(products[0]).toMatchObject({ cashback: "12.2%", href: "/shop/shein", shop: "Shein" });
  });

  it("given an id that is no sample (or a shop not live today) > then it is left out, never a broken card", () => {
    expect(savedProducts(["gone", "watch"], LIVE).map((product) => product.id)).toEqual([]);
  });
});

describe("filterSavedStores", () => {
  const stores = [
    { brand: "Klook Travel", cashback: "14%", href: "", id: "klook", logoUri: "", tint: "" },
    { brand: "B&W.th", cashback: "71.47%", href: "", id: "xtra-1", logoUri: "", tint: "" },
  ];

  it("given a search > then the names that hold it, any case", () => {
    expect(filterSavedStores(stores, "  KLOOK ").map((store) => store.id)).toEqual(["klook"]);
  });

  it("given no search > then all of them", () => {
    expect(filterSavedStores(stores, "")).toHaveLength(2);
  });
});

describe("filterSavedProducts", () => {
  const products = savedProducts(["pack", "earbuds"], LIVE);

  it("given Thai or English words, or the shop > then the products that match", () => {
    const pack = DISCOVER_SAMPLES.find((sample) => sample.id === "pack");
    expect(filterSavedProducts(products, pack?.name.th.slice(0, 6) ?? "").map((product) => product.id)).toEqual(["pack"]);
    expect(filterSavedProducts(products, "aliexpress").map((product) => product.id)).toEqual(["earbuds"]);
    expect(filterSavedProducts(products, pack?.name.en.toUpperCase() ?? "").map((product) => product.id)).toEqual(["pack"]);
  });
});
