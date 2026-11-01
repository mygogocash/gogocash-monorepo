import { describe, expect, it } from "vitest";

import {
  FIXTURE_ENDED,
  FIXTURE_LIVE,
  FIXTURE_NOW,
  FIXTURE_STARTS_LATER,
} from "./couponFixtures";
import {
  buildCouponListRow,
  canDeleteCoupon,
  countCouponFrames,
  couponBrandFilterOptions,
  couponStatusWords,
  filterCouponsByFrame,
} from "./couponsModel";

describe("couponsModel", () => {
  it("maps live / starts later / ended status words", () => {
    expect(couponStatusWords(FIXTURE_LIVE, FIXTURE_NOW)).toBe("Live");
    expect(couponStatusWords(FIXTURE_STARTS_LATER, FIXTURE_NOW)).toBe(
      "Starts later",
    );
    expect(couponStatusWords(FIXTURE_ENDED, FIXTURE_NOW)).toBe("Ended");
  });

  it("builds a list row with discount limits on a grey line", () => {
    const row = buildCouponListRow(FIXTURE_LIVE, FIXTURE_NOW);
    expect(row.name).toBe("Save ten");
    expect(row.code).toBe("SAVE10");
    expect(row.brand).toBe("Shopee TH");
    expect(row.discountLine).toBe("10%");
    expect(row.limitsLine).toContain("Min spend");
    expect(row.limitsLine).toContain("Max cap");
    expect(row.status).toBe("Live");
  });

  it("counts and filters frames", () => {
    const list = [FIXTURE_LIVE, FIXTURE_STARTS_LATER, FIXTURE_ENDED];
    expect(countCouponFrames(list, FIXTURE_NOW)).toEqual({
      live: 1,
      "starts-later": 1,
      ended: 1,
    });
    expect(filterCouponsByFrame(list, "live", FIXTURE_NOW)).toEqual([
      FIXTURE_LIVE,
    ]);
    expect(filterCouponsByFrame(list, "starts-later", FIXTURE_NOW)).toEqual([
      FIXTURE_STARTS_LATER,
    ]);
    expect(filterCouponsByFrame(list, "ended", FIXTURE_NOW)).toEqual([
      FIXTURE_ENDED,
    ]);
  });

  it("Delete is Admin / Super Admin only", () => {
    expect(canDeleteCoupon({ role: "admin", apiRole: "approver" })).toBe(true);
    expect(
      canDeleteCoupon({ role: "super_admin", apiRole: "superadmin" }),
    ).toBe(true);
    expect(canDeleteCoupon({ role: "editor", apiRole: "support" })).toBe(false);
    expect(canDeleteCoupon({ role: "viewer", apiRole: "viewer" })).toBe(false);
  });

  it("lists unique brands for the Brand filter", () => {
    expect(couponBrandFilterOptions([FIXTURE_LIVE])).toEqual([
      { value: "Shopee TH", label: "Shopee TH" },
    ]);
  });
});
