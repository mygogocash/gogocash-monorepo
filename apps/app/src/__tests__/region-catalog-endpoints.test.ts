import { describe, expect, it } from "vitest";

import {
  resolveCustomerAccountResourceEndpoint,
} from "@mobile/account/customerAccountResourceEndpoints";
import { buildOfferSearchPath } from "@mobile/account/searchResource";

describe("customer account resource > region-aware endpoints", () => {
  it("brandCatalog > given Thailand region > then appends country query param", () => {
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "brandCatalog", regionCode: "TH" })).toBe(
      "/offer?limit=20&page=1&country=TH",
    );
  });

  it("catalog > given Taiwan region > then appends country query param", () => {
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "catalog", regionCode: "TW" })).toBe(
      "/offer?limit=4&page=1&country=TW",
    );
  });

  // #1912 item 2: Xtra campaigns gained a market dimension server-side, but the
  // client kept requesting deals with no country, so a non-TH session was still
  // served the Thai voucher surface.
  it("brandPlatformDeals > given a non-TH region > then scopes deals to that market", () => {
    expect(
      resolveCustomerAccountResourceEndpoint({
        resourceId: "brandPlatformDeals",
        regionCode: "VN",
        merchantId: "1234",
      }),
    ).toBe("/explore/deals?platformOfferId=1234&limit=40&page=1&country=VN");
  });

  it("brandPlatformDeals > given Southeast Asia > then stays unscoped, as the other rails do", () => {
    expect(
      resolveCustomerAccountResourceEndpoint({
        resourceId: "brandPlatformDeals",
        regionCode: "SEA",
        merchantId: "1234",
      }),
    ).toBe("/explore/deals?platformOfferId=1234&limit=40&page=1");
  });

  it("brandCatalog > given Southeast Asia region > then omits country for client-side filtering", () => {
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "brandCatalog", regionCode: "SEA" })).toBe(
      "/offer?limit=20&page=1",
    );
  });

  it("landingRails > then resolves the public curated-rails endpoint with the market country", () => {
    // M0.5 — the server selects the market rail set by ?country; SEA (no
    // ISO-2) degrades to no filter, matching the catalog resources above.
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "landingRails", regionCode: "TH" })).toBe(
      "/offer/landing-rails?country=TH",
    );
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "landingRails", regionCode: "SEA" })).toBe(
      "/offer/landing-rails",
    );
  });

  it("topBrand > then resolves the public top-brands endpoint with the market country", () => {
    expect(resolveCustomerAccountResourceEndpoint({ resourceId: "topBrand", regionCode: "VN" })).toBe(
      "/offer/top-brands?country=VN",
    );
  });
});

describe("searchResource > buildOfferSearchPath", () => {
  it("given regionCode > then includes country in offer search path", () => {
    expect(
      buildOfferSearchPath({ limit: 20, page: 1, query: "shopee", regionCode: "TW" }),
    ).toBe("/offer?limit=20&page=1&search=shopee&country=TW");
  });

  it("given category > then includes category query for category-detail browse (#438)", () => {
    expect(
      buildOfferSearchPath({
        category: "Electronics",
        limit: 80,
        page: 1,
        regionCode: "TH",
      }),
    ).toBe("/offer?limit=80&page=1&category=Electronics&country=TH");
  });

  it("given category All > then omits category param", () => {
    expect(
      buildOfferSearchPath({ category: "All", limit: 80, page: 1 }),
    ).toBe("/offer?limit=80&page=1");
  });
});
