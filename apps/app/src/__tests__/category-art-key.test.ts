import { CATEGORY_ICON_KEYS } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  mapBackendCategoryDirectoryCards,
  resolveCategoryDirectoryCards,
} from "@mobile/account/directoryCatalogResource";
import {
  CATEGORY_ART_KEYS_BY_LABEL,
  resolveCategoryArtKey,
} from "@mobile/components/v2/categoryArt/categoryArtKey";
import { webCategoryDirectory } from "@mobile/design/webDesignParity";

/*
 * Regression for "every category card shows the same pasta photo":
 * mapBackendCategoryDirectoryCards used to hardcode imageAsset "popular-dinner"
 * for every backend category. Each card now carries its own illustrated art
 * key (icon_key → label → keyword → "default") and, when the admin uploaded
 * one, its own http(s) image.
 */

/** GET /offer/get-category/list shape, as staging returns it. */
const STAGING_CATEGORIES = [
  { _id: "c1", name: "Travel", icon_key: "travel" },
  { _id: "c2", name: "Food & Grocery", icon_key: "food" },
  { _id: "c3", name: "Fashion" },
  { _id: "c4", name: "Electronics", icon_key: "electronics" },
  { _id: "c5", name: "Digital Services" },
  { _id: "c6", name: "Education" },
  { _id: "c7", name: "Finance", icon_key: "finance" },
  { _id: "c8", name: "Gifting & Crafts" },
  { _id: "c9", name: "Home & Living", icon_key: "home" },
  { _id: "c10", name: "Health & Beauty", icon_key: "beauty" },
];

describe("category art key", () => {
  it("given an allow-listed admin icon_key > then it wins over the label", () => {
    expect(resolveCategoryArtKey({ iconKey: "pets", name: "Travel" })).toBe("pets");
    expect(resolveCategoryArtKey({ iconKey: " sports ", name: "Fashion" })).toBe("sports");
  });

  it("given an unknown or malformed icon_key > then the label decides", () => {
    expect(resolveCategoryArtKey({ iconKey: "not-a-key", name: "Travel" })).toBe("travel");
    expect(resolveCategoryArtKey({ iconKey: 42, name: "Home & Living" })).toBe("home");
    expect(resolveCategoryArtKey({ iconKey: null, name: "Health & Beauty" })).toBe("beauty");
  });

  it("given a label outside the staging table > then a keyword match picks the art", () => {
    expect(resolveCategoryArtKey({ name: "Pet Supplies" })).toBe("pets");
    expect(resolveCategoryArtKey({ name: "Hotels & Flights" })).toBe("travel");
    expect(resolveCategoryArtKey({ name: "Movies & Streaming" })).toBe("entertainment");
    expect(resolveCategoryArtKey({ name: "Car Care" })).toBe("auto");
  });

  it("given nothing recognisable > then the neutral default art, never a photo", () => {
    expect(resolveCategoryArtKey({ iconKey: "not-a-key", name: "Mystery Box" })).toBe("default");
    expect(resolveCategoryArtKey({ name: "   " })).toBe("default");
    expect(resolveCategoryArtKey({})).toBe("default");
  });

  it("given the label table > then every entry resolves to an allow-listed key", () => {
    const allowed = new Set<string>(CATEGORY_ICON_KEYS);
    for (const [label, key] of Object.entries(CATEGORY_ART_KEYS_BY_LABEL)) {
      expect(allowed.has(key), label).toBe(true);
      expect(resolveCategoryArtKey({ name: label }), label).toBe(key);
    }
  });
});

describe("category directory cards from the backend", () => {
  it("given staging categories > then no two cards share an art key and none carries a hardcoded photo", () => {
    const cards = mapBackendCategoryDirectoryCards(STAGING_CATEGORIES);

    expect(cards.map((card) => card.title)).toEqual(STAGING_CATEGORIES.map((item) => item.name));
    expect(cards.map((card) => card.iconKey)).toEqual([
      "travel",
      "food",
      "fashion",
      "electronics",
      "services",
      "education",
      "finance",
      "gift",
      "home",
      "beauty",
    ]);
    expect(new Set(cards.map((card) => card.iconKey)).size).toBe(cards.length);
    for (const card of cards) {
      expect(Object.keys(card).sort(), card.title).toEqual(["href", "iconKey", "title"]);
    }
  });

  it("given admin-uploaded images > then each card keeps its own image and cards without one get none", () => {
    const cards = mapBackendCategoryDirectoryCards({
      data: [
        { name: "Travel", icon_key: "travel", image: "https://media.gogocash.co/c/travel.webp" },
        { name: "Fashion", image: "https://media.gogocash.co/c/fashion.webp" },
        { name: "Education", image: "" },
        { name: "Finance", image: "data:image/png;base64,AAAA" },
        { name: "Electronics", image: "/uploads/electronics.png" },
        // A legacy Drive "Share" link serves an HTML interstitial; the shared
        // media resolver turns it into the thumbnail endpoint like brand logos.
        { name: "Gifting & Crafts", image: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view" },
      ],
    });

    // Founder 2026-07-22: uploads (incl. Drive-migrated ones) never reach the card;
    // each category draws its own illustrated art instead.
    expect(cards.map((card) => [card.title, card.iconKey, card.imageUri])).toEqual([
      ["Travel", "travel", undefined],
      ["Fashion", "fashion", undefined],
      ["Education", "education", undefined],
      ["Finance", "finance", undefined],
      ["Electronics", "electronics", undefined],
      ["Gifting & Crafts", "gift", undefined],
    ]);
  });

  it("given a duplicate category name > then the first document's key and image are used", () => {
    const cards = mapBackendCategoryDirectoryCards([
      { name: "Travel", icon_key: "travel", image: "https://media.gogocash.co/c/a.webp" },
      { name: "Travel", icon_key: "pets", image: "https://media.gogocash.co/c/b.webp" },
    ]);

    expect(new Set(cards.map((card) => card.iconKey))).toEqual(new Set(["travel"]));
  });

  it("given a non-backend source or an unusable payload > then fixture cards resolve their art by title", () => {
    const expected = [
      ["Travel", "travel"],
      ["Electronics", "electronics"],
      ["Beauty", "beauty"],
      ["Health & Beauty", "beauty"],
      ["Others", "default"],
    ];

    for (const [source, data] of [
      ["fixtures", STAGING_CATEGORIES],
      ["backend", "not-json"],
      ["backend", null],
    ] as const) {
      const cards = resolveCategoryDirectoryCards(source, data, webCategoryDirectory.cards);
      expect(cards.map((card) => [card.title, card.iconKey]), `${source}`).toEqual(expected);
      expect(cards.some((card) => "imageAsset" in card)).toBe(false);
    }
  });
});
