/**
 * Mock `/admin/shop-links*` for Marketplace shops (#4227).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";
import { __resetMockShopLinksForTest } from "@/lib/mockShopLinks";
import { __resetRolesForTest } from "@/lib/rbac/roleStore";

beforeEach(() => {
  __resetRolesForTest();
  __resetMockShopLinksForTest();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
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

describe("mock /admin/shop-links", () => {
  it("GET answers sample shops covering on, off and extra rate", async () => {
    const res = await call("GET", ["admin", "shop-links"], { role: "viewer" });
    expect(res.status).toBe(200);
    const body = res.body as { data: unknown[]; total: number; on: number };
    expect(body.total).toBe(3);
    expect(body.on).toBe(2);
    expect(body.data).toHaveLength(3);
  });

  it("GET with marketplace-shops:empty answers an empty list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "marketplace-shops:empty");
    const res = await call("GET", ["admin", "shop-links"]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ data: [], total: 0, on: 0 });
  });

  it("GET with marketplace-shops:error is a 500", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "marketplace-shops:error");
    const res = await call("GET", ["admin", "shop-links"]);
    expect(res.status).toBe(500);
  });

  it("GET with marketplace-shops:refused is a 403", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "marketplace-shops:refused");
    const res = await call("GET", ["admin", "shop-links"]);
    expect(res.status).toBe(403);
    expect(messageOf(res)).toMatch(/permission/i);
  });

  it("GET programmes answers live options", async () => {
    const res = await call("GET", ["admin", "shop-links", "programmes"], {
      query: { marketplace: "shopee", country: "TH" },
      role: "viewer",
    });
    expect(res.status).toBe(200);
    const body = res.body as { data: Array<{ offer_id: string }> };
    expect(body.data.some((row) => row.offer_id.includes("shopee"))).toBe(true);
  });

  it("POST create is Super Admin only", async () => {
    const refused = await call("POST", ["admin", "shop-links"], {
      role: "viewer",
      body: {
        shop_name: "Nope",
        marketplace: "shopee",
        country: "TH",
        shop_url: "https://shopee.co.th/nope",
        cashback_rate: 1,
        offer_id: "o-shopee-th-cps",
      },
    });
    expect(refused.status).toBe(403);
    expect(messageOf(refused)).toMatch(/Super Admin/i);

    const ok = await call("POST", ["admin", "shop-links"], {
      body: {
        shop_name: "Yes Shop",
        marketplace: "shopee",
        country: "TH",
        shop_url: "https://shopee.co.th/yes",
        cashback_rate: 1.5,
        offer_id: "o-shopee-th-cps",
      },
    });
    expect(ok.status).toBe(200);
    expect((ok.body as { shop_name: string }).shop_name).toBe("Yes Shop");
  });

  it("Xtra import preview and apply need Super Admin", async () => {
    const preview = await call(
      "POST",
      ["admin", "shop-links", "xtra-import", "preview"],
      { body: { country: "TH" } },
    );
    expect(preview.status).toBe(200);
    const plan = preview.body as {
      plan_hash: string;
      counts: { create: number };
    };
    expect(plan.counts.create).toBe(1);

    const refused = await call(
      "POST",
      ["admin", "shop-links", "xtra-import", "preview"],
      { role: "editor", body: { country: "TH" } },
    );
    expect(refused.status).toBe(403);

    const applied = await call("POST", ["admin", "shop-links", "xtra-import"], {
      body: {
        country: "TH",
        plan_hash: plan.plan_hash,
        confirm: true,
      },
    });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ created: 1, updated: 1, skipped: 2 });
  });
});
