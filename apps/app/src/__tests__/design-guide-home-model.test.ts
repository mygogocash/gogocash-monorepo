import { describe, expect, it } from "vitest";

import { brandCouponHeadline } from "@mobile/screens/guide/brand/brandGuideModel";
import { homeGuideSampleCoupons, homeGuideTopRates } from "@mobile/screens/guide/home/homeGuideModel";

const catalog = {
  data: [
    { _id: "a", categories: "Shopping", commission_store: 29.4, offer_name_display: "CapCut" },
    { _id: "b", categories: "Travel", commission_store: "14", offer_name_display: "Klook Travel" },
    { _id: "c", categories: "Travel", commission_store: 9.8, offer_name_display: "Traveloka" },
    { _id: "d", categories: "Travel", commission_store: 40, disabled: true, offer_name_display: "Hidden" },
  ],
  limit: 80,
  page: 1,
  total: 4,
  totalPages: 1,
};

describe("home guide model (owner approved the Home drawing, 2026-10-08)", () => {
  it("rate badges > given the shop list > then Shop shows the best rate of all and Travel the best travel rate", () => {
    expect(homeGuideTopRates(catalog)).toEqual({ all: "29.4%", travel: "14%" });
  });

  it("rate badges > given no shop list yet > then no badges", () => {
    expect(homeGuideTopRates(undefined)).toEqual({ all: null, travel: null });
  });

  it("rate badges > given only the top shops (preview build) > then Shop shows their best rate and Travel none", () => {
    expect(homeGuideTopRates(undefined, ["0.29%", "29.4%", "2.45%"])).toEqual({ all: "29.4%", travel: null });
  });

  it("preview coupons > given the preview build > then the drawing's four deals in order", () => {
    const coupons = homeGuideSampleCoupons(new Date(2026, 9, 8));
    expect(coupons.map((coupon) => coupon.brandName)).toEqual(["Shopee", "Klook Travel", "Shein", "Lotus's"]);
    expect(coupons.map((coupon) => brandCouponHeadline(coupon).value)).toEqual(["฿100", "฿200", "15", "10"]);
    expect(coupons.map((coupon) => coupon.endDate)).toEqual(["2026-10-09", "2026-10-12", "2026-10-14", "2026-10-11"]);
  });
});
