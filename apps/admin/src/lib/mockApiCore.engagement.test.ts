/**
 * Mock mode for the v2 Home engagement admin surfaces (Flash Sale, Floating
 * widget). (v2 also covers the Daily Rewards source filter on Withdraw Fee
 * Coupons; the Day-7 coupon is not ported, so that block is left out.)
 *
 * Reads return a contract-shaped answer so each page mounts; every write the
 * mock cannot honour is refused with an explicit "not available in mock mode"
 * error. A write must never come back 2xx without being stored.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  __resetWithdrawFeeCouponsForTest,
  handleMockApiRequest,
  type MockApiResult,
} from "@/lib/mockApiCore";
import { __resetRolesForTest } from "@/lib/rbac/roleStore";

beforeEach(() => {
  __resetRolesForTest();
  __resetWithdrawFeeCouponsForTest();
});

const call = (
  method: string,
  path: string[],
  opts: { query?: Record<string, string>; body?: unknown; role?: string } = {},
): Promise<MockApiResult> =>
  handleMockApiRequest({
    method,
    path,
    searchParams: new URLSearchParams(opts.query ?? {}),
    body: opts.body,
    role: opts.role ?? "super_admin",
  });

const messageOf = (res: MockApiResult): string =>
  String((res.body as { message?: unknown }).message ?? "");

const MOCK_UNAVAILABLE = /not available in mock mode/;

describe("mock /admin/flash-sales", () => {
  it("GET answers an empty campaign list so the Flash Sale page mounts", async () => {
    const res = await call("GET", ["admin", "flash-sales"], {
      query: { market: "TH" },
      role: "viewer",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ campaigns: [] });
  });

  it("GET refuses a market that is not a two-letter code", async () => {
    const res = await call("GET", ["admin", "flash-sales"], {
      query: { market: "Thailand" },
    });

    expect(res.status).toBe(400);
  });

  it.each([
    ["POST", ["admin", "flash-sales"]],
    ["PUT", ["admin", "flash-sales", "fs-1"]],
    ["DELETE", ["admin", "flash-sales", "fs-1"]],
  ])(
    "%s is refused with an explicit mock-mode error, never a silent save",
    async (method, path) => {
      const res = await call(method, path, {
        body: { market: "TH", title: "Midnight deals", items: [] },
      });

      expect(res.status).toBe(501);
      expect(messageOf(res)).toMatch(MOCK_UNAVAILABLE);
      expect(messageOf(res)).toContain("NEXT_PUBLIC_API_URL");
    },
  );

  it("a create leaves nothing behind for the next read", async () => {
    await call("POST", ["admin", "flash-sales"], { body: { market: "TH" } });

    const res = await call("GET", ["admin", "flash-sales"], {
      query: { market: "TH" },
    });

    expect(res.body).toEqual({ campaigns: [] });
  });

  it("gates writes at banner:manage, like the API", async () => {
    const res = await call("POST", ["admin", "flash-sales"], {
      role: "viewer",
      body: { market: "TH" },
    });

    expect(res.status).toBe(403);
    expect(messageOf(res)).toContain("banner:manage");
  });
});

describe("mock /admin/floating-widget", () => {
  it("GET /:market answers the market's empty set so the page mounts", async () => {
    const res = await call("GET", ["admin", "floating-widget", "TH"], {
      role: "viewer",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ market: "TH", widgets: [] });
  });

  it("GET without a valid market is a 400", async () => {
    const res = await call("GET", ["admin", "floating-widget", "THAILAND"]);

    expect(res.status).toBe(400);
  });

  it.each([
    ["PUT", ["admin", "floating-widget", "TH"]],
    ["POST", ["admin", "floating-widget", "media"]],
  ])(
    "%s is refused with an explicit mock-mode error, never a silent save",
    async (method, path) => {
      const res = await call(method, path, { body: { widgets: [] } });

      expect(res.status).toBe(501);
      expect(messageOf(res)).toMatch(MOCK_UNAVAILABLE);
    },
  );

  it("gates writes at banner:manage, like the API", async () => {
    const res = await call("PUT", ["admin", "floating-widget", "TH"], {
      role: "viewer",
      body: { widgets: [] },
    });

    expect(res.status).toBe(403);
    expect(messageOf(res)).toContain("banner:manage");
  });
});
