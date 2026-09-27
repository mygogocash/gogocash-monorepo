/**
 * Mock mode for the v2 Home engagement admin surfaces (Flash Sale, Floating
 * widget) and the Daily Rewards source filter on Withdraw Fee Coupons.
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

type CouponList = {
  data: Array<{
    _id: string;
    code: string;
    source?: string;
    disabled: boolean;
  }>;
  total: number;
};

describe("mock /admin/withdraw-fee-coupons source filter", () => {
  it("the team view (no source) hides system-issued coupons, including from the total", async () => {
    const res = await call("GET", ["admin", "withdraw-fee-coupons"]);
    const body = res.body as CouponList;

    expect(res.status).toBe(200);
    expect(body.data.some((row) => row.source === "daily_checkin")).toBe(false);
    expect(body.total).toBe(body.data.length);
    expect(body.data.map((row) => row.code)).toContain("FREEWD12");
  });

  it("?source=daily_checkin returns only system-issued coupons", async () => {
    const res = await call("GET", ["admin", "withdraw-fee-coupons"], {
      query: { source: "daily_checkin", limit: "100" },
    });
    const body = res.body as CouponList;

    expect(res.status).toBe(200);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.every((row) => row.source === "daily_checkin")).toBe(true);
    expect(body.total).toBe(body.data.length);
  });

  it("refuses an unknown source like the API does", async () => {
    const res = await call("GET", ["admin", "withdraw-fee-coupons"], {
      query: { source: "everything" },
    });

    expect(res.status).toBe(400);
  });

  it("refuses to disable a system-issued coupon with an explicit mock-mode error and leaves it unchanged", async () => {
    const list = await call("GET", ["admin", "withdraw-fee-coupons"], {
      query: { source: "daily_checkin" },
    });
    const target = (list.body as CouponList).data[0];

    const res = await call(
      "PATCH",
      ["admin", "withdraw-fee-coupons", target._id],
      { body: { disabled: true } },
    );

    expect(res.status).toBe(501);
    expect(messageOf(res)).toMatch(MOCK_UNAVAILABLE);

    const after = await call("GET", ["admin", "withdraw-fee-coupons"], {
      query: { source: "daily_checkin" },
    });
    const row = (after.body as CouponList).data.find(
      (item) => item._id === target._id,
    );
    expect(row?.disabled).toBe(false);
  });

  it("team coupons keep working: a disable PATCH is stored and read back", async () => {
    const res = await call(
      "PATCH",
      ["admin", "withdraw-fee-coupons", "wfc-team-12"],
      {
        body: { disabled: true },
      },
    );

    expect(res.status).toBe(200);
    const after = await call("GET", ["admin", "withdraw-fee-coupons"]);
    const row = (after.body as CouponList).data.find(
      (item) => item._id === "wfc-team-12",
    );
    expect(row?.disabled).toBe(true);
  });
});
