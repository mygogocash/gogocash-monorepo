import { describe, expect, it } from "vitest";

import type { CategoryDirectoryCard } from "@mobile/account/directoryCatalogResource";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { translateCopy } from "@mobile/i18n/messages";
import { categoryGuideRows, matchCategories } from "@mobile/screens/guide/categories/categoriesGuideModel";

/*
 * Categories, design B (owner picked 2026-10-10): one row per category with its
 * shop count and its first three shops' logos, in All shops' default order
 * (highest cashback first).
 */
function store(brand: string, cashback: string, category: string): BrandDirectoryStore {
  return {
    addedAt: "2026-01-01",
    brand,
    cashback,
    category,
    href: `/shop/${brand.toLowerCase()}`,
    id: brand.toLowerCase(),
    label: "",
    logoUri: brand === "NoLogo" ? "" : `https://media.example/${brand}.png`,
    popularity: 1,
    position: 1,
    shopType: "normal",
    showGrabCoupon: false,
    tint: "#000",
  };
}

const cards: CategoryDirectoryCard[] = [
  { href: "/category/Travel", iconKey: "travel", imageAsset: "popular-dinner", title: "Travel" },
  { href: "/category/Beauty", iconKey: "beauty", imageAsset: "popular-dinner", title: "Beauty" },
];

describe("categoryGuideRows", () => {
  it("given shops in a category > counts them and keeps the three highest cashback, highest first", () => {
    const stores = [
      store("Agoda", "4.9%", "Travel"),
      store("Klook", "14%", "travel"),
      store("Shein", "12.2%", "Fashion"),
      store("Traveloka", "9.8%", "Travel"),
      store("Tiqets", "1%", "Travel"),
    ];

    const [travel] = categoryGuideRows(cards, stores);

    expect(travel?.count).toBe(4);
    expect(travel?.logos.map((logo) => logo.brand)).toEqual(["Klook", "Traveloka", "Agoda"]);
    expect(travel?.href).toBe("/category/Travel");
    expect(travel?.iconKey).toBe("travel");
  });

  it("given a category with no shops > keeps the row with 0 and no logos", () => {
    const [, beauty] = categoryGuideRows(cards, [store("Klook", "14%", "Travel")]);

    expect(beauty?.title).toBe("Beauty");
    expect(beauty?.count).toBe(0);
    expect(beauty?.logos).toEqual([]);
  });

  it("given a shop with no logo > hands its name on so the row can show initials", () => {
    const [travel] = categoryGuideRows(cards, [store("NoLogo", "3%", "Travel")]);

    expect(travel?.logos).toEqual([{ brand: "NoLogo", logoUri: "" }]);
  });
});

describe("matchCategories", () => {
  const thai = (words: string) => translateCopy(words, "th");

  it("given Thai words > finds the category by the name the member sees (owner: fix Thai search)", () => {
    expect(matchCategories(cards, "การเดิน", thai).map((card) => card.title)).toEqual(["Travel"]);
  });

  it("given English words > still finds it by today's name", () => {
    expect(matchCategories(cards, " TRAV ", thai).map((card) => card.title)).toEqual(["Travel"]);
  });

  it("given no words > keeps every category; given no match > none", () => {
    expect(matchCategories(cards, "", thai)).toHaveLength(2);
    expect(matchCategories(cards, "zzz", thai)).toEqual([]);
  });
});
