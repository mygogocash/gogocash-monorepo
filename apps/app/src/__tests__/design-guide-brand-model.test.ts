import { describe, expect, it } from "vitest";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { brandCouponEnds, brandCouponHeadline, brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";

const base = { discount: null, discountCurrency: null, discountType: null, endDate: null, name: "Hotels" } as unknown as ShopCoupon;

describe("brand guide model (owner approved the Brand drawing, 2026-10-08)", () => {
  it("coupon headline > given 200 baht off > then '฿200' is the amount", () => {
    expect(brandCouponHeadline({ ...base, discount: 200, discountCurrency: "THB", discountType: "cash" })).toEqual({ kind: "amount", value: "฿200" });
  });

  it("coupon headline > given 8 percent off > then '8%'", () => {
    expect(brandCouponHeadline({ ...base, discount: 8, discountType: "percent" })).toEqual({ kind: "percent", value: "8" });
  });

  it("coupon headline > given no discount figure > then the coupon's own name leads", () => {
    expect(brandCouponHeadline(base)).toEqual({ kind: "name", value: "Hotels" });
  });

  it("coupon end > given 2026-10-12 > then 12 Oct; given none > then nothing", () => {
    const end = brandCouponEnds({ ...base, endDate: "2026-10-12" });
    expect([end?.getFullYear(), end?.getMonth(), end?.getDate()]).toEqual([2026, 9, 12]);
    expect(brandCouponEnds(base)).toBeNull();
  });

  it("preview coupons > given the preview build > then the drawing's two coupons, ฿200 and 8%", () => {
    const coupons = brandGuideSampleCoupons(new Date(2026, 9, 8));
    expect(coupons.map(brandCouponHeadline).map((h) => h.value)).toEqual(["฿200", "8"]);
    expect(coupons.map((c) => c.endDate)).toEqual(["2026-10-12", "2026-10-20"]);
    // #3130: a code-less coupon says whether Use can mint a link; the drawing's are usable.
    expect(coupons.map((c) => c.linkAvailable)).toEqual([true, true]);
  });
});
