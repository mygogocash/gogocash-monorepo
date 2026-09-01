import { describe, expect, it } from "vitest";

import {
  serializeCompetitorRates,
  shopbackRateFromList,
  upsertShopbackRate,
} from "./competitorRates";

const shopback = {
  platform: "shopback" as const,
  net_rate_percent: 8,
  as_of: "2026-08-31",
  caveat: "in_app_only" as const,
};

const magpie = {
  platform: "magpie" as const,
  net_rate_percent: 4,
  as_of: "2026-09-01",
  caveat: "none" as const,
};

describe("upsertShopbackRate", () => {
  it("replaces Shopback and keeps Magpie rows", () => {
    expect(
      upsertShopbackRate([shopback, magpie], {
        ...shopback,
        net_rate_percent: 9,
      }),
    ).toEqual([magpie, { ...shopback, net_rate_percent: 9 }]);
  });

  it("clears Shopback without dropping Magpie", () => {
    expect(upsertShopbackRate([shopback, magpie], null)).toEqual([magpie]);
  });
});

describe("shopbackRateFromList", () => {
  it("returns the Shopback row or null", () => {
    expect(shopbackRateFromList([magpie, shopback])).toEqual(shopback);
    expect(shopbackRateFromList([magpie])).toBeNull();
  });
});

describe("serializeCompetitorRates", () => {
  it("JSON-encodes the array for multipart PATCH", () => {
    expect(serializeCompetitorRates([shopback])).toBe(
      JSON.stringify([shopback]),
    );
    expect(serializeCompetitorRates(undefined)).toBe("[]");
  });
});
