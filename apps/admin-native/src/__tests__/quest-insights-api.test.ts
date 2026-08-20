import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listQuests } from "@admin/api/questApi";
import { getCouponInsights } from "@admin/api/couponInsightsApi";
import { getOffer } from "@admin/api/offersApi";

function clientReturning(body: unknown) {
  const request = vi.fn().mockResolvedValue(body);
  return {
    request,
    login: vi.fn(),
    logout: vi.fn(),
  } as unknown as AdminApiClient & {
    request: ReturnType<typeof vi.fn>;
  };
}

describe("listQuests", () => {
  it("hits /point/admin-get-quest — quests live under the POINT namespace", async () => {
    const client = clientReturning([]);
    await listQuests(client);
    expect(client.request).toHaveBeenCalledWith("/point/admin-get-quest");
  });

  it("reads a bare array and counts it", async () => {
    const rows = [{ _id: "q1", name: "August" }, { _id: "q2" }];
    await expect(listQuests(clientReturning(rows))).resolves.toEqual({
      rows,
      total: 2,
    });
  });

  it("returns empty rather than throwing on an unexpected shape", async () => {
    await expect(listQuests(clientReturning(null))).resolves.toEqual({
      rows: [],
      total: 0,
    });
  });

  it("does not fetch when the country assignment is empty", async () => {
    const client = clientReturning([{ _id: "q1" }]);
    await expect(listQuests(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    expect(client.request).not.toHaveBeenCalled();
  });
});

describe("getOffer", () => {
  it("uses /offer/:id, NOT /offer/admin/:id", async () => {
    // /offer/admin is the admin LIST; appending an id to it is not a route.
    const client = clientReturning({ _id: "o1" });
    await getOffer(client, "o1");
    expect(client.request).toHaveBeenCalledWith("/offer/o1");
  });

  it("encodes the id", async () => {
    const client = clientReturning({ _id: "x" });
    await getOffer(client, "a/b");
    expect(client.request).toHaveBeenCalledWith("/offer/a%2Fb");
  });

  it("returns null when the identifying field is absent", async () => {
    await expect(getOffer(clientReturning({}), "o1")).resolves.toBeNull();
  });
});

describe("getCouponInsights", () => {
  const full = {
    coupon: { code: "TEN", name: "10% off", offerName: "Shopee" },
    metrics: { codeCopies: 12, detailViews: 340, usageAmount: 7 },
  };

  it("hits the insights path with the id encoded", async () => {
    const client = clientReturning(full);
    await getCouponInsights(client, "c 1");
    expect(client.request).toHaveBeenCalledWith(
      "/offer/coupons/c%201/insights",
    );
  });

  it("flattens coupon and metrics into one row", async () => {
    await expect(
      getCouponInsights(clientReturning(full), "c1"),
    ).resolves.toEqual({
      code: "TEN",
      name: "10% off",
      offerName: "Shopee",
      codeCopies: 12,
      detailViews: 340,
      usageAmount: 7,
    });
  });

  it("coerces missing or non-finite metrics to 0, never NaN on a chart", async () => {
    const result = await getCouponInsights(
      clientReturning({
        coupon: { code: "X" },
        metrics: { codeCopies: Number.NaN },
      }),
      "c1",
    );
    expect(result).toMatchObject({
      codeCopies: 0,
      detailViews: 0,
      usageAmount: 0,
    });
  });

  it("returns null when neither coupon nor metrics is present", async () => {
    await expect(
      getCouponInsights(clientReturning({}), "c1"),
    ).resolves.toBeNull();
  });
});
