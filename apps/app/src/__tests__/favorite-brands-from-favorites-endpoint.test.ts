import { describe, expect, it } from "vitest";

import { mapFavoriteOffersToBrands } from "@mobile/account/favoriteResource";

/*
 * #1414 — the favorites grid never showed anything the member saved.
 *
 * `CustomerFavoriteBrandsScreen` derived its list by intersecting `favoriteIds`
 * against the `catalog` resource, which is `GET /offer?limit=4&page=1` — the
 * first FOUR rows of the public catalog. A favorite rendered only if its offer
 * happened to sit in that window. Shopee is an admin-curated Top Brand served
 * from a different endpoint entirely, so the intersection was always empty and
 * the member saw "No saved brands yet" over a brand they had just hearted.
 *
 * The write was never the problem. `GET /offer/favorite/:page/:limit` already
 * returns the member's own favorites, populated and presentation-projected —
 * `fetchFavoriteOfferIds` simply threw the offer documents away and kept the
 * id strings. This maps that payload instead, so the list is the server's
 * answer rather than a guess assembled from an unrelated four-row page.
 */
describe("mapFavoriteOffersToBrands (#1414)", () => {
  const shopee = {
    _id: "695f3063bff67c7fc8e5c749",
    offer_id: 5030,
    merchant_id: 103876,
    offer_name: "Shopee TH (KOL) - CPS",
    offer_name_display: "Shopee",
    commission_store: 0.29,
    logo: "https://cdn.example/shopee.png",
  };

  it("#1414 > given a favorite absent from the public catalog page > then it still maps to a brand row", () => {
    const brands = mapFavoriteOffersToBrands({
      data: [{ offer_id: shopee }],
    });

    expect(brands).toHaveLength(1);
    expect(brands[0]).toMatchObject({
      id: "695f3063bff67c7fc8e5c749",
      name: "Shopee",
      href: "/shop/695f3063bff67c7fc8e5c749",
    });
  });

  it("#1414 > given several favorites > then every one is returned, not just catalog-page overlaps", () => {
    const brands = mapFavoriteOffersToBrands({
      data: [
        { offer_id: shopee },
        { offer_id: { ...shopee, _id: "other-id", offer_name_display: "Lazada" } },
      ],
    });

    expect(brands.map((brand) => brand.name)).toEqual(["Shopee", "Lazada"]);
  });

  /*
   * The endpoint returns `offer_id` populated, but a row whose offer was
   * deleted server-side comes back as a bare id string (or null). Those must
   * drop out rather than render a nameless card — the member's other favorites
   * still have to show.
   */
  it("#1414 > given an unpopulated or missing favorite row > then it is skipped, not rendered blank", () => {
    const brands = mapFavoriteOffersToBrands({
      data: [
        { offer_id: "bare-id-string" },
        { offer_id: null },
        {},
        { offer_id: shopee },
      ],
    });

    expect(brands).toHaveLength(1);
    expect(brands[0]?.name).toBe("Shopee");
  });

  it("#1414 > given an empty favorites payload > then no brands", () => {
    expect(mapFavoriteOffersToBrands({ data: [] })).toEqual([]);
    expect(mapFavoriteOffersToBrands(undefined)).toEqual([]);
  });
});
