import { describe, expect, it } from "vitest";

import {
  mapFavoriteOffersToCatalogBrands,
  mapOffersToCatalogBrands,
} from "@mobile/api/catalogMapper";
import { isOfferListResponse } from "@mobile/api/catalogTypes";
import type { OfferListResponse } from "@mobile/api/catalogTypes";

// Maps the live GET /offer envelope (shape verified against production) into the
// brand-card view-model the favorite screen renders. The sample mirrors a real
// record (Klook Travel) plus a sparse record to pin every fallback.
const sampleResponse: OfferListResponse = {
  page: 1,
  limit: 4,
  total: 181,
  totalPages: 46,
  data: [
    {
      _id: "68e360b7d1a55e0e7f455b84",
      offer_id: 803,
      offer_name: "Klook Travel - CPS",
      offer_name_display: "Klook Travel",
      categories: "Travel",
      commission_store: 3.5,
      logo: "https://img.involve.asia/ia_logo/803_unjtmslX.png",
      extra_store: true,
      offer_display_tags: { grab_coupon_tag: true },
      disabled: false,
      status: "approved",
    },
    {
      // Sparse record: no display name, no category, no logo, no coupon flag.
      _id: "aaaa1111bbbb2222cccc3333",
      offer_name: "Mystery Shop - CPS",
      commission_store: "12",
      disabled: false,
      status: "approved",
    },
  ],
};

describe("catalog mapper > mapOffersToCatalogBrands", () => {
  it("given a live offer record > then maps id, display name, category, cashback, href, coupon and logo", () => {
    const [brand] = mapOffersToCatalogBrands(sampleResponse);
    expect(brand).toMatchObject({
      id: "68e360b7d1a55e0e7f455b84",
      name: "Klook Travel",
      category: "Travel",
      cashback: "3.5%",
      href: "/shop/68e360b7d1a55e0e7f455b84",
      showGrabCoupon: true,
      logo: "https://img.involve.asia/ia_logo/803_unjtmslX.png",
    });
  });

  // Grab-coupon pill must track the admin "Grab Coupon" toggle
  // (offer_display_tags.grab_coupon_tag) — NOT extra_store (the Top Brands flag).
  // Regression: a Top Brand with the coupon toggle OFF was falsely showing it.
  it("given a Top Brand (extra_store) with grab_coupon_tag off > then no coupon pill", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [{ ...sampleResponse.data[0], extra_store: true, offer_display_tags: {} }],
    });
    expect(brand.showGrabCoupon).toBe(false);
  });

  it("given grab_coupon_tag on with extra_store off > then shows the coupon pill", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          extra_store: false,
          offer_display_tags: { grab_coupon_tag: true },
        },
      ],
    });
    expect(brand.showGrabCoupon).toBe(true);
  });

  // "Expire in {n} days" tag maps from the admin toggle (expire_in_days_enabled
  // + expire_in_days); null when off or the count is missing/non-positive.
  it("given expire_in_days_enabled with a positive count > then maps expireInDays", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          offer_display_tags: {
            expire_in_days_enabled: true,
            expire_in_days: 7,
          },
        },
      ],
    });
    expect(brand.expireInDays).toBe(7);
  });

  it("given the expire toggle off or a null/zero count > then expireInDays is null", () => {
    const off = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          offer_display_tags: { expire_in_days_enabled: false, expire_in_days: 9 },
        },
      ],
    })[0];
    const noCount = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          offer_display_tags: { expire_in_days_enabled: true, expire_in_days: null },
        },
      ],
    })[0];
    expect(off.expireInDays).toBeNull();
    expect(noCount.expireInDays).toBeNull();
  });

  it("#316 > given an enabled admin brand-category override > then catalog uses the override", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          categories: "Shopping",
          offer_display_tags: {
            brand_category_enabled: true,
            brand_category_label: "Digital Services",
          },
        },
      ],
    });

    expect(brand.category).toBe("Digital Services");
  });

  it("#316 > given a disabled category override > then catalog keeps the partner feed category", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          ...sampleResponse.data[0],
          categories: "Shopping",
          offer_display_tags: {
            brand_category_enabled: false,
            brand_category_label: "Digital Services",
          },
        },
      ],
    });

    expect(brand.category).toBe("Shopping");
  });

  it("given logo_desktop from admin > then prefers it over legacy logo", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          _id: "shopee-offer",
          offer_name: "Shopee TH",
          commission_store: 1,
          logo: "https://cdn.example/legacy.png",
          logo_desktop: "https://cdn.example/desktop.png",
          disabled: false,
          status: "approved",
        },
      ],
    });

    expect(brand.logo).toBe("https://cdn.example/desktop.png");
  });

  it("given a staging media logo > then routes it through the image transform", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          _id: "media-offer",
          offer_name: "Media Brand TH",
          commission_store: 2,
          logo: "https://media-staging.gogocash.co/brands/media-logo.png",
          disabled: false,
          status: "approved",
        },
      ],
    });

    expect(brand.logo).toBe(
      "https://media-staging.gogocash.co/brands/media-logo.png",
    );
  });

  it("given a sparse record > then falls back to offer_name, Others category, no coupon, no logo", () => {
    const [, brand] = mapOffersToCatalogBrands(sampleResponse);
    expect(brand).toMatchObject({
      id: "aaaa1111bbbb2222cccc3333",
      name: "Mystery Shop - CPS",
      category: "Others",
      cashback: "12%",
      showGrabCoupon: false,
    });
    expect(brand.logo).toBeUndefined();
  });

  it("given a percentage string from the backend > then it does not append a duplicate percent sign", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          _id: "percent-string",
          offer_name: "Percent String Shop",
          commission_store: "8.5%",
          disabled: false,
          status: "approved",
        },
      ],
    });

    expect(brand.cashback).toBe("8.5%");
  });

  // #428 — product-type rows saved but headline commission_store missing.
  it("given missing commission_store but product_type rates > then uses the highest product rate", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          _id: "pt-fallback",
          offer_name: "Product Type Shop",
          disabled: false,
          status: "approved",
          product_type: [
            { name: "Fashion", pay_in: "cashback", commission_info: "3.5" },
            { name: "Beauty", pay_in: "cashback", commission_info: "7" },
            { name: "Heading", is_tagline: true, commission_info: "99" },
          ],
        },
      ],
    });

    expect(brand.cashback).toBe("7%");
  });

  it("given commission_store 0 with product_type rates > then uses the highest product rate", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        {
          _id: "pt-zero-store",
          offer_name: "Zero Store Shop",
          commission_store: 0,
          disabled: false,
          status: "approved",
          product_type: [
            { name: "Beauty", pay_in: "cashback", commission_info: "6.5" },
          ],
        },
      ],
    });

    expect(brand.cashback).toBe("6.5%");
  });

  it("given any record > then derives a stable tint from the brand name", () => {
    const first = mapOffersToCatalogBrands(sampleResponse);
    const second = mapOffersToCatalogBrands(sampleResponse);
    // Deterministic: same name → same tint, and it's a hex color.
    expect(first[0].tint).toBe(second[0].tint);
    expect(first[0].tint).toMatch(/^#[0-9A-F]{6}$/i);
    // Different names should usually differ — at minimum both resolve to palette colors.
    expect(first[1].tint).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("given a record without a usable name or id > then drops it", () => {
    const mapped = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [{ _id: "", offer_name: "" }, ...sampleResponse.data],
    });
    expect(mapped).toHaveLength(2);
    expect(mapped[0].name).toBe("Klook Travel");
  });

  it("given an empty envelope > then returns an empty list", () => {
    expect(mapOffersToCatalogBrands({ ...sampleResponse, data: [] })).toEqual([]);
  });

  it("given hidden or unapproved records > then drops them from customer cards", () => {
    const mapped = mapOffersToCatalogBrands({
      ...sampleResponse,
      data: [
        ...sampleResponse.data,
        {
          _id: "hidden",
          offer_name: "Hidden Brand",
          disabled: true,
          status: "approved",
        },
        {
          _id: "pending",
          offer_name: "Pending Brand",
          disabled: false,
          status: "pending",
        },
        {
          _id: "pending-review",
          offer_name: "Pending Review Brand",
          disabled: false,
          status: "pending_review",
        },
        {
          _id: "rejected",
          offer_name: "Rejected Brand",
          disabled: false,
          status: "rejected",
        },
      ],
    });

    expect(mapped.map((brand) => brand.name)).toEqual(["Klook Travel", "Mystery Shop - CPS"]);
  });
});

/*
 * GH #1414 — the Favorite Brands screen derived its saved list by intersecting
 * the member's favorite ids with `/offer?limit=4&page=1`. Any brand outside those
 * four catalog rows rendered the empty state while its heart stayed filled
 * everywhere else in the app. These pin the replacement: favorites are read from
 * their own payload, which already carries everything the card needs.
 */
describe("catalog mapper > mapFavoriteOffersToCatalogBrands", () => {
  it("renders a favorite that is nowhere near the first catalog page", () => {
    const mapped = mapFavoriteOffersToCatalogBrands({
      data: [
        {
          _id: "fav-row-1",
          offer_id: {
            _id: "shopee-offer",
            offer_name: "Shopee",
            offer_name_display: "Shopee TH",
            commissions: [{ commission_percentage: "5" }],
          },
        },
      ],
    });

    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.id).toBe("shopee-offer");
    expect(mapped[0]?.name).toBe("Shopee TH");
    // The card links by offer id, exactly as a catalog row does.
    expect(mapped[0]?.href).toBe("/shop/shopee-offer");
  });

  it("drops rows the API left unpopulated instead of inventing a placeholder card", () => {
    const mapped = mapFavoriteOffersToCatalogBrands({
      data: [
        { _id: "row-a", offer_id: "raw-id-only" },
        { _id: "row-b", offer_id: null },
        { _id: "row-c" },
        {
          _id: "row-d",
          offer_id: { _id: "real", offer_name: "Real Brand" },
        },
      ],
    });

    expect(mapped.map((brand) => brand.name)).toEqual(["Real Brand"]);
  });

  it("still applies catalog visibility rules to favorited offers", () => {
    const mapped = mapFavoriteOffersToCatalogBrands({
      data: [
        {
          offer_id: {
            _id: "hidden",
            offer_name: "Rejected Brand",
            status: "rejected",
          },
        },
        {
          offer_id: { _id: "shown", offer_name: "Live Brand" },
        },
      ],
    });

    expect(mapped.map((brand) => brand.name)).toEqual(["Live Brand"]);
  });

  it("returns nothing for a payload that is not the favorites envelope", () => {
    expect(mapFavoriteOffersToCatalogBrands(null)).toEqual([]);
    expect(mapFavoriteOffersToCatalogBrands("nope")).toEqual([]);
    expect(mapFavoriteOffersToCatalogBrands({})).toEqual([]);
    expect(mapFavoriteOffersToCatalogBrands({ data: "not-an-array" })).toEqual([]);
  });
});

describe("catalog mapper > isOfferListResponse", () => {
  it("accepts the live envelope and rejects fixture arrays and junk", () => {
    expect(isOfferListResponse(sampleResponse)).toBe(true);
    expect(isOfferListResponse([{ id: "fixture-row" }])).toBe(false);
    expect(isOfferListResponse(null)).toBe(false);
    expect(isOfferListResponse("nope")).toBe(false);
  });
});
