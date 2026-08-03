import { describe, expect, it } from "vitest";

import {
  formatXtraCashback,
  mapExploreShopsToDirectoryStores,
} from "@mobile/account/exploreShopsResource";

describe("formatXtraCashback", () => {
  it("renders a fractional rate as a percent", () => {
    expect(formatXtraCashback(0.015)).toBe("1.5%");
    expect(formatXtraCashback(0.0325)).toBe("3.25%");
    expect(formatXtraCashback(0.1)).toBe("10%");
  });
  it("returns empty for missing/zero/invalid rates", () => {
    expect(formatXtraCashback(0)).toBe("");
    expect(formatXtraCashback(undefined)).toBe("");
    expect(formatXtraCashback(Number.NaN)).toBe("");
  });
});

describe("mapExploreShopsToDirectoryStores (REQ-APP-2)", () => {
  it("maps rows into the BrandDirectoryStore shape with the Xtra flag", () => {
    const stores = mapExploreShopsToDirectoryStores({
      data: [
        {
          shopId: 1001,
          shopName: "Alpha Mall Store",
          shopType: "mall",
          shopImage: "https://cf/alpha",
          cashbackRate: 0.015,
          trackingLink: "https://invl.me/alpha",
          offerId: "offer-abc",
          country: "Thailand",
        },
      ],
    });
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({
      brand: "Alpha Mall Store",
      cashback: "1.5%",
      // #711 — resolved Xtra shops carry the `?xtra=1` marker so the shop-detail
      // screen reuses the pre-minted trackingLink + aff_sub (no mint, cap safe).
      href: "/shop/offer-abc?xtra=1&xtraShopId=1001",
      id: "xtra-1001",
      isXtra: true,
      logoUri: "https://cf/alpha",
      shopType: "normal",
    });
  });

  // #711 / REQ-ATTR-1 — a resolved Xtra shop must route through the internal
  // shop-detail flow WITH the xtra marker, never mint a fresh per-user link.
  it("resolved Xtra shop route preserves the exact shop row identity", () => {
    const stores = mapExploreShopsToDirectoryStores({
      data: [
        {
          shopId: 7,
          shopName: "Resolved Brand",
          cashbackRate: 0.03,
          trackingLink: "https://invl.me/resolved",
          offerId: "660f00000000000000000abc",
        },
      ],
    });
    expect(stores[0].href).toBe(
      "/shop/660f00000000000000000abc?xtra=1&xtraShopId=7",
    );
  });

  it("omits an orphan shop because it has no server-registerable offer identity", () => {
    const stores = mapExploreShopsToDirectoryStores({
      data: [
        {
          shopId: 2,
          shopName: "Orphan Shop",
          cashbackRate: 0.02,
          trackingLink: "https://invl.me/orphan-tracked",
          shopLink: "https://shopee.co.th/orphan",
          offerId: null,
        },
      ],
    });
    expect(stores).toEqual([]);
  });

  it("omits a signed-in orphan shop rather than exposing an unreceipted direct link", () => {
    const stores = mapExploreShopsToDirectoryStores(
      {
        data: [
          {
            shopId: 3,
            shopName: "Orphan Shop",
            cashbackRate: 0.02,
            trackingLink: "https://invl.me/orphan-tracked",
            offerId: null,
          },
        ],
      },
      "660f00000000000000000abc",
    );
    expect(stores).toEqual([]);
  });

  it("orphan raw shopLink fallback is never decorated with aff_sub (no affiliate params)", () => {
    const stores = mapExploreShopsToDirectoryStores(
      {
        data: [
          {
            shopId: 4,
            shopName: "Raw Only",
            cashbackRate: 0.02,
            shopLink: "https://shopee.co.th/orphan",
            offerId: null,
          },
        ],
      },
      "660f00000000000000000abc",
    );
    expect(stores).toEqual([]);
  });

  it("does not fall back to a raw shop link when an orphan has no trackingLink", () => {
    const stores = mapExploreShopsToDirectoryStores({
      data: [
        {
          shopId: 2,
          shopName: "Orphan Shop",
          cashbackRate: 0.02,
          shopLink: "https://shopee.co.th/orphan",
          offerId: null,
        },
      ],
    });
    expect(stores).toEqual([]);
  });

  it("skips rows with no name, no cashback, or no usable href; empty payload -> []", () => {
    expect(mapExploreShopsToDirectoryStores(null)).toEqual([]);
    expect(mapExploreShopsToDirectoryStores({ data: [] })).toEqual([]);
    const stores = mapExploreShopsToDirectoryStores({
      data: [
        { shopId: 1, cashbackRate: 0.02, offerId: "x" }, // no name
        { shopId: 2, shopName: "No Rate", offerId: "y" }, // no cashback
        { shopId: 3, shopName: "No Href", cashbackRate: 0.02 }, // no offerId + no shopLink
      ],
    });
    expect(stores).toEqual([]);
  });
});
