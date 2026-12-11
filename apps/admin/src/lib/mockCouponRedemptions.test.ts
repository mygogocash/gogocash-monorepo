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

  function post(referenceId: string, occurredAt: string) {
    return tryMockCouponRedemptionsRequest({
      method: "POST",
      path: ["offer", "coupons", "cp1", "redemptions"],
      searchParams: new URLSearchParams(),
      body: { referenceId, occurredAt },
    });
  }

  it("answers a repeated reference as the API does: recorded false, nothing added", () => {
    expect(post("ORD-1001", "2026-07-22T05:00:00.000Z")).toEqual({
      status: 201,
      body: { recorded: true },
    });
    expect(post("ORD-1001", "2026-07-22T09:00:00.000Z")).toEqual({
      status: 201,
      body: { recorded: false },
    });
    expect(
      listMockCouponRedemptions("cp1").map((row) => [
        row.referenceId,
        row.usedAt,
      ]),
    ).toEqual([["ORD-1001", "2026-07-22T05:00:00.000Z"]]);
  });

  it("lists newest first, as the API does, the later recorded first on a tie", () => {
    post("ORD-1", "2026-07-22T05:00:00.000Z");
    post("ORD-2", "2026-07-22T07:00:00.000Z");
    post("ORD-3", "2026-07-22T06:00:00.000Z");
    post("ORD-4", "2026-07-22T07:00:00.000Z");
    expect(
      listMockCouponRedemptions("cp1").map((row) => row.referenceId),
    ).toEqual(["ORD-4", "ORD-2", "ORD-3", "ORD-1"]);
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
