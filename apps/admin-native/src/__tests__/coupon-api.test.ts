import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listCoupons } from "@admin/api/couponApi";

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

const q = { page: 0, pageSize: 20, search: "" };
const rows = [{ _id: "c1", name: "10% off", code: "TEN" }];

describe("listCoupons", () => {
  it("hits /offer/get-coupon — coupons hang off the offer namespace", async () => {
    // There is no /admin/coupons; guessing one 404s into an empty list.
    const client = clientReturning({ data: rows });
    await listCoupons(client, q);
    expect((client.request.mock.calls[0] as [string])[0]).toMatch(
      /^\/offer\/get-coupon\?/,
    );
  });

  it("converts 0-indexed paging to 1-indexed", async () => {
    const client = clientReturning({ data: rows });
    await listCoupons(client, { ...q, page: 6 });
    expect((client.request.mock.calls[0] as [string])[0]).toContain("page=7");
  });

  it("coerces a STRING total — this endpoint sends page/limit as strings", async () => {
    // Rendering `body.total` straight would print a string that happens to
    // look right until it is used arithmetically.
    await expect(
      listCoupons(clientReturning({ data: rows, total: "42" }), q),
    ).resolves.toMatchObject({ total: 42 });
  });

  it("falls back to 0 for a non-numeric total rather than NaN", async () => {
    await expect(
      listCoupons(clientReturning({ data: rows, total: "many" }), q),
    ).resolves.toMatchObject({ total: 0 });
  });

  it("omits a whitespace-only search", async () => {
    const client = clientReturning({ data: rows });
    await listCoupons(client, { ...q, search: "   " });
    expect((client.request.mock.calls[0] as [string])[0]).not.toContain(
      "search",
    );
  });

  it("normalises a missing envelope", async () => {
    await expect(listCoupons(clientReturning({}), q)).resolves.toEqual({
      rows: [],
      total: 0,
    });
  });

  it("does not fetch when the country assignment is empty", async () => {
    const client = clientReturning({ data: rows });
    await expect(listCoupons(client, q, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    expect(client.request).not.toHaveBeenCalled();
  });

  it("propagates auth failure", async () => {
    const client = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(listCoupons(client, q)).rejects.toThrow(/not signed in/i);
  });
});
