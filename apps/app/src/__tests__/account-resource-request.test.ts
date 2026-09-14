import { describe, expect, it } from "vitest";
import {
  PUBLIC_CMS_COUNTRY_QUERY_CODES,
  PUBLIC_CMS_COUNTRY_QUERY_OMIT_CODES,
  shouldAppendPublicCmsCountryQuery,
} from "@gogocash/contracts";
import { PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS } from "../account/customerAccountResourceIds";
import {
  resolveCustomerAccountResourceRequest,
  shouldFetchCustomerAccountResourceFromBackend,
} from "../account/customerAccountResourceEndpoints";

describe("shouldAppendPublicCmsCountryQuery", () => {
  it.each([
    ["TH", true],
    ["VN", true],
    ["PH", true],
    ["LA", true],
    ["ID", true],
    ["MY", true],
    ["MM", true],
    ["SG", false],
    ["TW", false],
    ["CN", false],
    ["JP", false],
    ["US", false],
    ["FR", false],
    ["SEA", false],
  ] as const)("%s > then append=%s", (code, expected) => {
    expect(shouldAppendPublicCmsCountryQuery(code)).toBe(expected);
  });

  it("omit codes are picker chrome, never CMS tenants", () => {
    for (const code of PUBLIC_CMS_COUNTRY_QUERY_OMIT_CODES) {
      expect(PUBLIC_CMS_COUNTRY_QUERY_CODES).not.toContain(code);
      expect(shouldAppendPublicCmsCountryQuery(code)).toBe(false);
    }
  });
});

describe("resolveCustomerAccountResourceRequest", () => {
  it("offers > then describes the real backend contract: POST /offer/my-offers with a paged body", () => {
    expect(
      resolveCustomerAccountResourceRequest({ resourceId: "offers" }),
    ).toEqual({
      body: { limit: 10, page: 1 },
      method: "POST",
      path: "/offer/my-offers",
    });
  });

  it("profile > then stays a plain GET of the existing endpoint", () => {
    expect(
      resolveCustomerAccountResourceRequest({ resourceId: "profile" }),
    ).toEqual({
      method: "GET",
      path: "/user/profile",
    });
  });

  it("wallet > then describes the real backend contract: POST /withdraw/check", () => {
    expect(
      resolveCustomerAccountResourceRequest({ resourceId: "wallet" }),
    ).toEqual({
      method: "POST",
      path: "/withdraw/check",
    });
  });

  it("walletTransactions > then describes the transaction feed: POST /withdraw/list-check", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "walletTransactions",
      }),
    ).toEqual({
      method: "POST",
      path: "/withdraw/list-check",
    });
  });

  it("brandCatalog > then requests a modest first page for faster home paint", () => {
    expect(
      resolveCustomerAccountResourceRequest({ resourceId: "brandCatalog" }),
    ).toEqual({
      method: "GET",
      path: "/offer?limit=20&page=1&country=TH",
    });
  });

  it("merchant > then keeps the encoded merchant id in the GET path", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        merchantId: "brand a",
        resourceId: "merchant",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/brand%20a",
    });
  });

  it("homeBanner + TH > then appends country=TH", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "TH",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home?country=TH",
    });
  });

  it("homeBanner + VN > then appends country=VN", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "VN",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home?country=VN",
    });
  });

  it("homeBanner + PH > then appends country=PH so empty is empty, not Thai", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "PH",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home?country=PH",
    });
  });

  it("homeBanner + ID > then appends country=ID", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "ID",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home?country=ID",
    });
  });

  it("homeBanner + MM > then appends country=MM so empty is empty, not Thai", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "MM",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home?country=MM",
    });
  });

  it("homeBanner + SG > then omits country so Singapore keeps the Thai public read", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "SG",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home",
    });
  });

  it("homeBanner + TW > then omits country so Taiwan keeps the Thai public read", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "TW",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home",
    });
  });

  it("homeBanner + US > then omits country so ISO-seed picker chrome keeps the Thai public read", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "US",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home",
    });
  });

  it("homeBanner + FR > then omits country so a French OS locale keeps the Thai public read", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "FR",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home",
    });
  });

  it("homeBanner + SEA > then omits country", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "homeBanner",
        regionCode: "SEA",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-home",
    });
  });

  it("merchantCoupons > then requests public coupons for the encoded merchant id", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        merchantId: "brand a",
        resourceId: "merchantCoupons",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/get-coupon-id/brand%20a",
    });
  });

  // #2611 — the cross-brand browse. Unlike merchantCoupons this takes no
  // merchant id, because the whole point is reaching coupons without already
  // having a brand in mind.
  it("publicCoupons > then requests every live coupon with no merchant scope", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        merchantId: "ignored-brand",
        resourceId: "publicCoupons",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/public-coupons",
    });
  });

  it.each([
    ["allBrandBanner", "/offer/banner-specific-page/all-brands?country=TH"],
    ["allShopBanner", "/offer/banner-specific-page/all-shops?country=TH"],
    [
      "productDiscoveryBanner",
      "/offer/banner-specific-page/product-discovery?country=TH",
    ],
  ] as const)(
    "%s > then requests its isolated public specific-page banner",
    (resourceId, path) => {
      expect(resolveCustomerAccountResourceRequest({ resourceId })).toEqual({
        method: "GET",
        path,
      });
    },
  );

  it("allShopBanner + VN > then sends country=VN", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "allShopBanner",
        regionCode: "VN",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-specific-page/all-shops?country=VN",
    });
  });

  it("allShopBanner + TW > then omits country so Taiwan keeps Thai artwork", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "allShopBanner",
        regionCode: "TW",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-specific-page/all-shops",
    });
  });

  it("allShopBanner + US > then omits country so ISO-seed picker chrome keeps Thai artwork", () => {
    expect(
      resolveCustomerAccountResourceRequest({
        resourceId: "allShopBanner",
        regionCode: "US",
      }),
    ).toEqual({
      method: "GET",
      path: "/offer/banner-specific-page/all-shops",
    });
  });
});

describe("PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS", () => {
  it("includes merchant coupons with the public admin-curated resources", () => {
    expect(PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS).toEqual([
      "allBrandBanner",
      "allShopBanner",
      "brandPlatformDeals",
      "brandPlatformShops",
      "exploreXtraShops",
      "homeBanner",
      "landingRails",
      "merchant",
      "merchantCoupons",
      "productDiscoveryBanner",
      // #2611 — the cross-brand browse is admin-curated content on a no-auth
      // route, same as merchantCoupons, so it loads live even in fixtures mode.
      "publicCoupons",
      "topBrand",
    ]);
  });
});

describe("shouldFetchCustomerAccountResourceFromBackend", () => {
  const apiUrl = "http://localhost:8080";

  it("fixtures mode + topBrand + apiUrl > then fetches from backend", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "topBrand",
        enabled: true,
        apiUrl,
      }),
    ).toBe(true);
  });

  it("fixtures mode + homeBanner + apiUrl > then fetches from backend", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "homeBanner",
        enabled: true,
        apiUrl,
      }),
    ).toBe(true);
  });

  it("fixtures mode + merchant + apiUrl > then fetches from backend", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "merchant",
        enabled: true,
        apiUrl,
      }),
    ).toBe(true);
  });

  it("fixtures mode + merchantCoupons + apiUrl > then fetches from backend", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "merchantCoupons",
        enabled: true,
        apiUrl,
      }),
    ).toBe(true);
  });

  it("fixtures mode + profile > then stays on fixtures only", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "profile",
        enabled: true,
        apiUrl,
      }),
    ).toBe(false);
  });

  it("fixtures mode + topBrand + empty apiUrl > then does not fetch", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "fixtures",
        resourceId: "topBrand",
        enabled: true,
        apiUrl: "",
      }),
    ).toBe(false);
  });

  it("backend mode + profile + apiUrl > then fetches from backend", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "backend",
        resourceId: "profile",
        enabled: true,
        apiUrl,
      }),
    ).toBe(true);
  });

  it("disabled mode > then never fetches", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "disabled",
        resourceId: "topBrand",
        enabled: true,
        apiUrl,
      }),
    ).toBe(false);
  });

  it("enabled false > then never fetches", () => {
    expect(
      shouldFetchCustomerAccountResourceFromBackend({
        accountDataSource: "backend",
        resourceId: "topBrand",
        enabled: false,
        apiUrl,
      }),
    ).toBe(false);
  });
});
