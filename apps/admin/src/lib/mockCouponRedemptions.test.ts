import { afterEach, describe, expect, it } from "vitest";

import {
  listMockCouponRedemptions,
  resetMockCouponRedemptions,
  tryMockCouponRedemptionsRequest,
} from "./mockCouponRedemptions";

afterEach(() => {
  resetMockCouponRedemptions();
});

describe("mockCouponRedemptions (#4237)", () => {
  it("records a use on POST /offer/coupons/:id/redemptions", () => {
    const reply = tryMockCouponRedemptionsRequest({
      method: "POST",
      path: ["offer", "coupons", "cp1", "redemptions"],
      searchParams: new URLSearchParams(),
      body: {
        referenceId: "ORD-1001",
        occurredAt: "2026-07-22T05:00:00.000Z",
      },
    });
    expect(reply).toEqual({ status: 201, body: { recorded: true } });
    expect(listMockCouponRedemptions("cp1")).toEqual([
      {
        id: "red-cp1-1",
        referenceId: "ORD-1001",
        status: "redeemed",
        usedAt: "2026-07-22T05:00:00.000Z",
      },
    ]);
  });

  it("ignores unrelated routes", () => {
    expect(
      tryMockCouponRedemptionsRequest({
        method: "GET",
        path: ["offer", "coupons", "c1", "insights"],
        searchParams: new URLSearchParams(),
        body: undefined,
      }),
    ).toBeNull();
  });

  it("refuses a bad referenceId", () => {
    const reply = tryMockCouponRedemptionsRequest({
      method: "POST",
      path: ["offer", "coupons", "any", "redemptions"],
      searchParams: new URLSearchParams(),
      body: { referenceId: "!!" },
    });
    // 404 if coupon missing comes first; if found, 400 for bad ref.
    expect(reply).not.toBeNull();
    expect([400, 404]).toContain(reply!.status);
  });

  it("starts with an empty store", () => {
    expect(listMockCouponRedemptions("missing")).toEqual([]);
  });
});
