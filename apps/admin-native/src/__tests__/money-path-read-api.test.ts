import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import {
  listConversions,
  listFeeRates,
  listMembershipUsers,
  listMissingOrders,
  listStuckReservations,
  listSubscriptions,
  listTransactions,
  listWithdrawFeeCoupons,
} from "@admin/api/moneyPathReadApi";
import { resolveScreenTarget } from "@admin/migration/screenRegistry";

function client(body: unknown = { data: [] }) {
  const request = vi.fn().mockResolvedValue(body);
  return {
    request,
    login: vi.fn(),
    logout: vi.fn(),
  } as unknown as AdminApiClient & {
    request: ReturnType<typeof vi.fn>;
  };
}

const q = { page: 0, pageSize: 20, search: "" };

describe("reachability", () => {
  it("every screen this module serves is refused natively", () => {
    // The point of shipping dark: the code exists and is covered, but no
    // operator can be routed to it without an explicit approval entry.
    for (const route of [
      "/transactions",
      "/missing-orders",
      "/stuck-reservations",
      "/conversion",
      "/fee",
      "/membership",
      "/subscription",
      "/coupon/withdraw-fee",
    ]) {
      expect(resolveScreenTarget(route), route).toMatchObject({
        target: "web",
      });
    }
  });

  it("exposes NO mutating operation", async () => {
    const api = await import("@admin/api/moneyPathReadApi");
    // On this band a wrong write moves money. Approve/retry/clear/export must
    // not appear here until a parallel run has been exercised in a non-payout
    // window.
    expect(Object.keys(api).sort()).toEqual([
      "listConversions",
      "listFeeRates",
      "listMembershipUsers",
      "listMissingOrders",
      "listStuckReservations",
      "listSubscriptions",
      "listTransactions",
      "listWithdrawFeeCoupons",
    ]);
  });
});

describe("endpoints", () => {
  it("maps each collection to its real path", async () => {
    for (const [fn, path] of [
      [listTransactions, "/admin/transactions"],
      [listMissingOrders, "/admin/missing-orders"],
      // Affiliate namespace — NOT a top-level /admin/stuck-reservations.
      [listStuckReservations, "/admin/affiliate/stuck-reservations"],
      // Singular: conversion-all, not /admin/conversions.
      [listConversions, "/admin/conversion-all"],
      [listFeeRates, "/admin/get-fee-rate"],
      [listMembershipUsers, "/admin/membership/users"],
      // Nested twice under the subscription namespace.
      [listSubscriptions, "/admin/subscription/subscriptions"],
      // Top-level route: NOT nested under /coupon or /withdraw, despite the
      // screen living at /coupon/withdraw-fee. Neither half predicts it.
      [listWithdrawFeeCoupons, "/admin/withdraw-fee-coupons"],
    ] as const) {
      const c = client();
      await fn(c, q);
      expect((c.request.mock.calls[0] as [string])[0]).toMatch(
        new RegExp(`^${path.replace(/\//g, "\\/")}\\?`),
      );
    }
  });

  it("converts 0-indexed paging to 1-indexed", async () => {
    const c = client();
    await listTransactions(c, { ...q, page: 3 });
    expect((c.request.mock.calls[0] as [string])[0]).toContain("page=4");
  });

  it("omits a whitespace-only search", async () => {
    const c = client();
    await listMissingOrders(c, { ...q, search: "  " });
    expect((c.request.mock.calls[0] as [string])[0]).not.toContain("search");
  });
});

describe("totals", () => {
  const rows = [{ _id: "t1" }, { _id: "t2" }];

  it("prefers an explicit total over the row count", async () => {
    await expect(
      listTransactions(client({ data: rows, total: 4210 }), q),
    ).resolves.toMatchObject({ total: 4210 });
  });

  it("coerces a string total, as /offer/get-coupon also returns", async () => {
    await expect(
      listTransactions(client({ data: rows, total: "4210" }), q),
    ).resolves.toMatchObject({ total: 4210 });
  });

  it("falls back to the row count rather than showing NaN beside a payout", async () => {
    await expect(
      listTransactions(client({ data: rows, total: "lots" }), q),
    ).resolves.toMatchObject({ total: 2 });
  });

  it("normalises a missing envelope", async () => {
    await expect(listStuckReservations(client({}), q)).resolves.toEqual({
      rows: [],
      total: 0,
    });
  });

  it("clamps market onto conversion-all only", async () => {
    const conversions = client();
    await listConversions(conversions, q, ["TH"]);
    expect((conversions.request.mock.calls[0] as [string])[0]).toBe(
      "/admin/conversion-all?page=1&limit=20&market=TH",
    );
    const transactions = client();
    await listTransactions(transactions, q, ["TH"]);
    expect((transactions.request.mock.calls[0] as [string])[0]).toBe(
      "/admin/transactions?page=1&limit=20",
    );
  });

  it("does not fetch when the country assignment is empty", async () => {
    const c = client({ data: [{ _id: "t1" }] });
    await expect(listTransactions(c, q, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listConversions(c, q, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    expect(c.request).not.toHaveBeenCalled();
  });

  it("propagates auth failure rather than showing an empty ledger", async () => {
    const failing = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(listTransactions(failing, q)).rejects.toThrow(
      /not signed in/i,
    );
  });
});
