import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetCouponArchivesForTest,
  __resetWithdrawDetailUserEditsForTest,
  __resetWithdrawFeeCouponsForTest,
  handleMockApiRequest,
  type MockApiResult,
} from "@/lib/mockApiCore";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";
import { __resetRolesForTest } from "@/lib/rbac/roleStore";
import { escapeRegExp } from "@/lib/securityPrimitives";

beforeEach(() => {
  __resetRolesForTest();
  __resetCouponArchivesForTest();
  __resetWithdrawFeeCouponsForTest();
  __resetWithdrawDetailUserEditsForTest();
});
afterEach(() => vi.unstubAllEnvs());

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

describe("admin self-profile", () => {
  it("GET /admin/profile > then it returns the signed-in mock admin without a password hash", async () => {
    const res = await call("GET", ["admin", "profile"], { role: "viewer" });
    expect(res.status).toBe(200);
    const body = res.body as {
      username?: string;
      email?: string;
      password?: string;
    };
    expect(body.email).toBe("admin@gogocash.co");
    expect(body.username).toBeTruthy();
    expect(body.password).toBeUndefined();
  });

  // #5112: GET and PATCH /admin/profile answer every AdminProfileResponse
  // field at the top level, as the API does, including the role's
  // permissions. The API also sends session_version and __v, which the admin
  // never reads.
  const PROFILE_KEYS = [
    "_id",
    "countrySet",
    "createdAt",
    "email",
    "permissions",
    "role",
    "scope",
    "updatedAt",
    "username",
  ];

  it("GET /admin/profile > then it answers every AdminProfileResponse key at the top level, with the role's permissions (#5112)", async () => {
    const res = await call("GET", ["admin", "profile"], { role: "viewer" });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(PROFILE_KEYS);
    expect(body.role).toBe("super_admin");
    expect(body.permissions).toEqual(ROLE_PERMISSIONS.super_admin);
  });

  it("PATCH /admin/profile > then it answers the same shape as GET (#5112)", async () => {
    const res = await call("PATCH", ["admin", "profile"], {
      role: "viewer",
      body: { username: "admin" },
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(PROFILE_KEYS);
    expect(body.permissions).toEqual(ROLE_PERMISSIONS.super_admin);
  });

  it("POST /admin/mycashback-claim/request > given an unknown email > then it 200s without a code", async () => {
    const res = await call("POST", ["admin", "mycashback-claim", "request"], {
      role: "super_admin",
      body: {
        userId: "u1",
        channel: "email",
        target: "nobody@example.com",
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("123456");
  });

  it("withdraw detail > odd mock users stay linked so the Linked badge is reviewable", async () => {
    const res = await call("POST", ["withdraw", "list-check-admin", "u1"]);
    expect(res.status).toBe(200);
    expect(
      (res.body as { user?: { hasLinkedMyCashback?: boolean } }).user
        ?.hasLinkedMyCashback,
    ).toBe(true);
  });

  it("withdraw detail > a GGC + MCB request comes back as two rows, the MCB leg pointing at its parent, as the API sends it", async () => {
    const res = await call("POST", ["withdraw", "list-check-admin", "u1"]);
    const list = (
      res.body as {
        withdrawList: {
          _id: string;
          status: string;
          amount_total: number;
          mycashback_id: string[];
          parent_withdraw_id?: string;
        }[];
      }
    ).withdrawList;
    const leg = list.find((row) => row.parent_withdraw_id);
    const parent = list.find((row) => row._id === leg?.parent_withdraw_id);
    expect(parent).toMatchObject({ status: "pending", mycashback_id: [] });
    expect(leg).toMatchObject({ status: "pending", amount_total: 500 });
    expect(leg?.mycashback_id.length).toBeGreaterThan(0);
  });

  it("withdraw detail > even mock users are unlinked so the Link card is reviewable", async () => {
    const res = await call("POST", ["withdraw", "list-check-admin", "u2"]);
    expect(res.status).toBe(200);
    const user = (
      res.body as {
        user?: {
          hasLinkedMyCashback?: boolean;
          firstName?: string;
          lastName?: string;
          emailMcb?: string;
          fullName?: string;
        };
      }
    ).user;
    expect(user?.hasLinkedMyCashback).toBe(false);
    expect(user?.firstName).not.toBe("Alice");
    expect(user?.lastName).not.toBe("Smith");
    expect(user?.emailMcb).toBeFalsy();
    expect(user?.fullName).toBe("Bob Johnson");
    expect(user?.firstName).toBe("Bob");
  });

  it("POST /admin/mycashback-claim/request > given a known email > then it 200s without returning the code", async () => {
    const res = await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u2",
        channel: "email",
        target: "mcb_2@example.com",
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("123456");
  });

  it("POST /admin/mycashback-claim/verify > given the mock code > then that user reads as linked", async () => {
    await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u2",
        channel: "email",
        target: "mcb_2@example.com",
      },
    });
    const verified = await call(
      "POST",
      ["admin", "mycashback-claim", "verify"],
      {
        body: {
          userId: "u2",
          channel: "email",
          target: "mcb_2@example.com",
          code: "123456",
        },
      },
    );
    expect(verified.status).toBe(200);
    const detail = await call("POST", ["withdraw", "list-check-admin", "u2"]);
    expect(
      (detail.body as { user?: { hasLinkedMyCashback?: boolean } }).user
        ?.hasLinkedMyCashback,
    ).toBe(true);
  });

  it("POST /admin/mycashback-claim/verify > given another user's MyCashback email > then it reports a conflict and stays unlinked", async () => {
    await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u2",
        channel: "email",
        target: "mcb_1@example.com",
      },
    });
    const verified = await call(
      "POST",
      ["admin", "mycashback-claim", "verify"],
      {
        body: {
          userId: "u2",
          channel: "email",
          target: "mcb_1@example.com",
          code: "123456",
        },
      },
    );
    expect(verified.status).toBe(200);
    expect(verified.body).toEqual(
      expect.objectContaining({
        linked: [],
        alreadyLinked: [],
        conflicted: ["mcb1"],
      }),
    );
    const detail = await call("POST", ["withdraw", "list-check-admin", "u2"]);
    expect(
      (detail.body as { user?: { hasLinkedMyCashback?: boolean } }).user
        ?.hasLinkedMyCashback,
    ).toBe(false);
  });

  it("GET /admin/get-mycashback-user/u2 > when unlinked > then it returns no profile", async () => {
    const res = await call("GET", ["admin", "get-mycashback-user", "u2"]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("GET /admin/get-mycashback-user/u1 > when linked > then it returns that MyCashback row", async () => {
    const res = await call("GET", ["admin", "get-mycashback-user", "u1"]);
    expect(res.status).toBe(200);
    expect((res.body as Array<{ _id?: string }>)[0]?._id).toBe("mcb1");
  });

  it("POST /admin/mycashback-claim/request > given the national form of a MyCashback phone > then it 200s", async () => {
    const res = await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u2",
        channel: "phone",
        target: "0910000001",
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("123456");
  });

  it("POST /admin/mycashback-claim/request > given the GoGoCash profile phone > then it 200s without minting a code", async () => {
    const res = await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u2",
        channel: "phone",
        target: "+66810000001",
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("123456");
    const verified = await call(
      "POST",
      ["admin", "mycashback-claim", "verify"],
      {
        body: {
          userId: "u2",
          channel: "phone",
          target: "+66810000001",
          code: "123456",
        },
      },
    );
    expect(verified.status).toBe(400);
  });

  it("POST /admin/mycashback-claim/verify > given this user's already-linked account > then it reports alreadyLinked", async () => {
    await call("POST", ["admin", "mycashback-claim", "request"], {
      body: {
        userId: "u1",
        channel: "email",
        target: "mcb_1@example.com",
      },
    });
    const verified = await call(
      "POST",
      ["admin", "mycashback-claim", "verify"],
      {
        body: {
          userId: "u1",
          channel: "email",
          target: "mcb_1@example.com",
          code: "123456",
        },
      },
    );
    expect(verified.status).toBe(200);
    expect(verified.body).toEqual(
      expect.objectContaining({
        linked: [],
        conflicted: [],
        alreadyLinked: ["mcb1"],
      }),
    );
  });

  it("POST /admin/change-password > given a wrong current password > then it returns 400 not 401", async () => {
    const res = await call("POST", ["admin", "change-password"], {
      role: "viewer",
      body: { currentPassword: "nope", password: "new-secret-1" },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(
      expect.objectContaining({ message: "Current password is incorrect" }),
    );
  });
});

describe("pagination clamping", () => {
  it("clamps page<1 and non-numeric limit to sane values", async () => {
    const res = await call("GET", ["admin"], {
      query: { page: "0", limit: "abc" },
    });
    expect(res.status).toBe(200);
    const body = res.body as {
      data: unknown[];
      pagination: { page: number; limit: number; totalPages: number };
    };
    expect(body.pagination.page).toBeGreaterThanOrEqual(1);
    expect(body.pagination.limit).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(body.pagination.totalPages)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
  });
});

describe("withdraw-fee team coupons", () => {
  it("lists the seeded 12 free withdrawals coupon", async () => {
    const res = await call("GET", ["admin", "withdraw-fee-coupons"]);
    expect(res.status).toBe(200);
    const body = res.body as {
      data: Array<{
        code: string;
        usage_per_user: number;
        discount_mode: string;
      }>;
    };
    expect(body.data[0]?.code).toBe("FREEWD12");
    expect(body.data[0]?.usage_per_user).toBe(12);
    expect(body.data[0]?.discount_mode).toBe("waive");
  });

  it("creates a waive coupon and rejects a viewer write", async () => {
    const created = await call("POST", ["admin", "withdraw-fee-coupons"], {
      body: {
        code: "TEAM12B",
        name: "12 free withdrawals",
        discount_mode: "waive",
        usage_per_user: 12,
        unlimited_quantity: true,
        start_at: "2026-01-01T00:00:00.000Z",
        end_at: "2026-12-31T23:59:59.000Z",
      },
    });
    expect(created.status).toBe(200);
    const denied = await call("POST", ["admin", "withdraw-fee-coupons"], {
      role: "viewer",
      body: { code: "NOPE", name: "x", discount_mode: "waive" },
    });
    expect(denied.status).toBe(403);
  });
});

describe("withdraw-fee coupon partial edits (#5157)", () => {
  it("a PATCH that carries only quantity changes a limited coupon's total uses, as the API does", async () => {
    const created = await call("POST", ["admin", "withdraw-fee-coupons"], {
      body: {
        code: "LIMIT5",
        name: "Limited perk",
        discount_mode: "percent",
        discount_value: 10,
        unlimited_quantity: false,
        quantity: 5,
        usage_per_user: 1,
        start_at: "2026-10-31T17:00:00.000Z",
        end_at: "2026-11-30T16:59:59.999Z",
      },
    });
    expect(created.status).toBe(200);
    const id = (created.body as { _id: string })._id;
    const patched = await call("PATCH", ["admin", "withdraw-fee-coupons", id], {
      body: { quantity: 7 },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      quantity: 7,
      unlimited_quantity: false,
      name: "Limited perk",
      start_at: "2026-10-31T17:00:00.000Z",
      end_at: "2026-11-30T16:59:59.999Z",
    });
  });
});

describe("coupon archive parity", () => {
  it("archives a coupon from admin history and the customer offer response", async () => {
    const before = await call("GET", ["offer", "get-coupon"], {
      query: { limit: "550", page: "1" },
    });
    const coupons = (
      before.body as {
        data: Array<{ _id: string; offer_id: { _id: string } }>;
      }
    ).data;
    const coupon = coupons.find((item) => item._id === "cp1");
    expect(coupon).toBeDefined();

    const deleted = await call("DELETE", ["offer", "coupons", "cp1"], {
      role: "admin",
    });
    expect(deleted).toMatchObject({
      status: 200,
      body: { archived: true, id: "cp1" },
    });

    const history = await call("GET", ["offer", "get-coupon"], {
      query: { limit: "550", page: "1" },
    });
    expect(
      (history.body as { data: Array<{ _id: string }> }).data,
    ).not.toContainEqual(expect.objectContaining({ _id: "cp1" }));

    const customerCoupons = await call("GET", [
      "offer",
      "get-coupon-id",
      coupon!.offer_id._id,
    ]);
    expect(customerCoupons.body).not.toContainEqual(
      expect.objectContaining({ _id: "cp1" }),
    );
  });

  it.each(["editor", "support", "viewer"])(
    "rejects coupon archive for the lower %s tier",
    async (role) => {
      const response = await call("DELETE", ["offer", "coupons", "cp1"], {
        role,
      });

      expect(response).toMatchObject({
        status: 403,
        body: {
          message: expect.stringContaining("admin"),
        },
      });
    },
  );
});

describe("policy category create (mock parity with POST /admin/create-category)", () => {
  it("creates a category from the fetcherPost tuple body shape", async () => {
    const res = await call("POST", ["admin", "create-category"], {
      body: { data: { name: "  New category  " } },
    });
    expect(res.status).toBe(200);
    const body = res.body as { _id: string; name: string };
    expect(body._id).toBeTruthy();
    expect(body.name).toBe("New category");
  });

  it("rejects a missing name with 400", async () => {
    const res = await call("POST", ["admin", "create-category"], {
      body: { data: {} },
    });
    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toBe("name is required");
  });

  it("persists a default category banner from a FormData draft", async () => {
    const create = await call("POST", ["admin", "create-category"], {
      body: { data: { name: "Policy banner category" } },
    });
    const categoryId = (create.body as { _id: string })._id;
    const formData = new FormData();
    formData.append(
      "banner",
      new File(["wide-banner"], "wide.png", { type: "image/png" }),
    );

    const update = await call(
      "PATCH",
      ["admin", "update-category", categoryId],
      { body: formData },
    );
    expect(update.status).toBe(200);

    const categories = (await call("GET", ["offer", "get-category", "list"]))
      .body as Array<{ _id: string; banner?: string }>;
    expect(
      categories.find((category) => category._id === categoryId)?.banner,
    ).toMatch(new RegExp(`^category-banner/${escapeRegExp(categoryId)}/`));
  });
});

describe("policy unified save (mock parity with PUT /policy)", () => {
  it("requires terms on first save, accepts a flat DTO, and explicitly clears existing terms", async () => {
    const categoryId = "policy-unified-save-category";
    const bannerOnly = await call("PUT", ["policy"], {
      body: {
        category_id: categoryId,
        banner: { primary_locale: "en", translations: { en: "Banner" } },
      },
    });
    expect(bannerOnly.status).toBe(400);
    expect((bannerOnly.body as { message: string }).message).toBe(
      "Terms & conditions are required for a new policy.",
    );

    const create = await call("PUT", ["policy"], {
      body: {
        category_id: categoryId,
        terms: { primary_locale: "en", translations: { en: "Terms" } },
        banner: { primary_locale: "en", translations: { en: "Banner" } },
      },
    });
    expect(create.status).toBe(200);

    const clear = await call("PUT", ["policy"], {
      body: { category_id: categoryId, clear_terms: true },
    });
    expect(clear.status).toBe(200);

    const list = (await call("GET", ["policy", "category-list"]))
      .body as Array<{
      category_id: string;
      terms?: unknown;
      banner?: unknown;
    }>;
    const saved = list.find((row) => row.category_id === categoryId);
    expect(saved).not.toHaveProperty("terms");
    expect(saved).toHaveProperty("banner");
  });
});

describe("policy aggregate save (mock parity with PUT /policy/aggregate)", () => {
  it("creates category metadata and policy together, then replays the same request key", async () => {
    const form = new FormData();
    form.set("request_key", "mock-policy-aggregate-1");
    form.set("category_name", "  Mock   Travel  ");
    form.set("icon_key", "travel");
    form.set(
      "policy",
      JSON.stringify({
        category_id: "__new__",
        terms: { primary_locale: "en", translations: { en: "Terms" } },
        banner: { primary_locale: "en", translations: { en: "Banner" } },
      }),
    );
    form.set(
      "default_banner",
      new File(["banner"], "travel.png", { type: "image/png" }),
    );

    const first = await call("PUT", ["policy", "aggregate"], { body: form });
    const replay = await call("PUT", ["policy", "aggregate"], { body: form });

    expect(first.status).toBe(200);
    expect(replay).toEqual(first);
    expect(first.body).toMatchObject({
      request_key: "mock-policy-aggregate-1",
      category: {
        name: "Mock Travel",
        icon_key: "travel",
        lifecycle_status: "active",
        banner: expect.stringContaining("category-banner/"),
      },
      policy: {
        terms: { translations: { en: "Terms" } },
        banner: { translations: { en: "Banner" } },
      },
    });
  });

  it("rejects request-key reuse with a different aggregate payload", async () => {
    const form = new FormData();
    form.set("request_key", "mock-policy-aggregate-1");
    form.set("category_name", "Different category");
    form.set("icon_key", "food");
    form.set("policy", JSON.stringify({ category_id: "__new__" }));

    const response = await call("PUT", ["policy", "aggregate"], {
      body: form,
    });
    expect(response.status).toBe(409);
  });
});

describe("banner slot updates", () => {
  it("isolates all three specific-page targets and keeps the legacy alias", async () => {
    const targets = ["all-brands", "all-shops", "product-discovery"] as const;
    const before = new Map<string, Record<string, unknown>>();

    for (const target of targets) {
      const response = await call("GET", [
        "admin",
        "banner-specific-page",
        target,
      ]);
      expect(response.status).toBe(200);
      expect(
        String((response.body as Record<string, unknown>).image_1),
      ).toMatch(/^\/images\/carousel\//);
      before.set(target, response.body as Record<string, unknown>);
    }

    await call("POST", ["admin", "banner-specific-page", "all-shops"], {
      body: { link_1: "https://all-shops-only.example" },
    });

    expect(
      (await call("GET", ["admin", "banner-specific-page", "all-shops"])).body,
    ).toMatchObject({ link_1: "https://all-shops-only.example" });
    expect(
      (await call("GET", ["admin", "banner-specific-page", "all-brands"])).body,
    ).toMatchObject({ link_1: before.get("all-brands")?.link_1 });
    expect(
      (
        await call("GET", [
          "admin",
          "banner-specific-page",
          "product-discovery",
        ])
      ).body,
    ).toMatchObject({ link_1: before.get("product-discovery")?.link_1 });

    const legacy = await call("GET", ["admin", "banner-all-brand-page"]);
    expect(legacy.body).toEqual(
      (await call("GET", ["admin", "banner-specific-page", "all-brands"])).body,
    );

    await call("POST", ["admin", "banner-specific-page", "all-shops"], {
      body: { link_1: String(before.get("all-shops")?.link_1 ?? "") },
    });
  });

  it("specific-page > given market VN > then does not leak the TH carousel", async () => {
    const th = await call("GET", [
      "admin",
      "banner-specific-page",
      "all-shops",
    ]);
    expect(th.status).toBe(200);
    expect((th.body as Record<string, unknown>).image_1).toBeTruthy();

    const vnEmpty = await call(
      "GET",
      ["admin", "banner-specific-page", "all-shops"],
      { query: { market: "VN" } },
    );
    expect(vnEmpty.status).toBe(200);
    expect(vnEmpty.body).toBeNull();

    await call("POST", ["admin", "banner-specific-page", "all-shops"], {
      query: { market: "VN" },
      body: { link_1: "https://vn-shops.example" },
    });
    expect(
      (
        await call("GET", ["admin", "banner-specific-page", "all-shops"], {
          query: { market: "VN" },
        })
      ).body,
    ).toMatchObject({ link_1: "https://vn-shops.example" });
    expect(
      (await call("GET", ["admin", "banner-specific-page", "all-shops"])).body,
    ).toMatchObject({ link_1: (th.body as Record<string, unknown>).link_1 });
  });

  it("persists only edited slot fields while preserving other slots", async () => {
    const baseline = await call("GET", ["admin", "banner-home"]);
    expect(baseline.status).toBe(200);
    const before = baseline.body as Record<string, unknown>;

    const update = await call("POST", ["admin", "banner-home"], {
      body: {
        link_1: "https://slot-1-updated.example",
        image_1: "slot-1-updated",
        enabled_1: false,
        start_date_1: "2026-07-01",
        end_date_1: "2026-07-31",
      },
    });
    expect(update.status).toBe(200);

    const updated = (await call("GET", ["admin", "banner-home"]))
      .body as Record<string, unknown>;
    expect(updated.link_1).toBe("https://slot-1-updated.example");
    expect(updated.image_1).toBe("slot-1-updated");
    expect(updated.enabled_1).toBe(false);
    expect(updated.start_date_1).toBe("2026-07-01");
    expect(updated.end_date_1).toBe("2026-07-31");
    expect(updated.link_2).toBe(before.link_2);
    expect(updated.image_2).toBe(before.image_2);
    expect(updated.enabled_2).toBe(before.enabled_2);

    await call("POST", ["admin", "banner-home"], {
      body: {
        link_1: String(before.link_1 || ""),
        image_1: before.image_1 == null ? "" : String(before.image_1),
        enabled_1: before.enabled_1,
        start_date_1: String(before.start_date_1 || ""),
        end_date_1: String(before.end_date_1 || ""),
      },
    });
  });

  it("clears a slot image when clear_image flag is sent", async () => {
    await call("POST", ["admin", "banner-home"], {
      body: {
        link_2: "",
        enabled_2: false,
        start_date_2: "",
        end_date_2: "",
        clear_image_2: true,
      },
    });

    const updated = (await call("GET", ["admin", "banner-home"]))
      .body as Record<string, unknown>;
    expect(updated.image_2).toBeNull();
    expect(updated.link_2).toBe("");
    expect(updated.enabled_2).toBe(false);
  });

  it("persists uploaded File blobs from FormData bodies", async () => {
    const formData = new FormData();
    formData.append("link_3", "https://slot-3-file.example");
    formData.append("enabled_3", "true");
    formData.append("start_date_3", "");
    formData.append("end_date_3", "");
    formData.append(
      "image_3",
      new File(["banner-bytes"], "slot-3.png", { type: "image/png" }),
    );

    const update = await call("POST", ["admin", "banner-home"], {
      body: formData,
    });
    expect(update.status).toBe(200);

    const updated = (await call("GET", ["admin", "banner-home"]))
      .body as Record<string, unknown>;
    expect(updated.link_3).toBe("https://slot-3-file.example");
    expect(String(updated.image_3)).toMatch(/^mock-drive-image_3-/);
  });
});

describe("top-brands config", () => {
  it("round-trips ordered identities and derives cashback from live offers", async () => {
    const brands = [
      { offerId: "o2", cashback: "12%" },
      { offerId: "o1", cashback: "8%" },
    ];

    const put = await call("PUT", ["admin", "top-brands"], {
      body: { brands },
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({
      success: true,
      brands: brands.map(({ offerId }) => ({ offerId, cashback: "" })),
    });

    const get = await call("GET", ["admin", "top-brands"]);
    expect(get.status).toBe(200);
    const body = get.body as {
      brands: typeof brands;
      items: Array<{ _id: string }>;
      maxBrands: number;
      order: string[];
    };
    expect(body.order).toEqual(["o2", "o1"]);
    expect(body.brands).toEqual([
      { offerId: "o2", cashback: "4%" },
      { offerId: "o1", cashback: "5%" },
    ]);
    expect(body.items.map((item) => item._id)).toEqual(["o2", "o1"]);
    expect(body.maxBrands).toBe(30);
  });

  it("#479 rejects disabled offers on PUT /admin/top-brands", async () => {
    const { mockOffers } = await import("@/app/api/mock/data");
    const target = mockOffers.find((offer) => offer._id === "o1");
    expect(target).toBeTruthy();
    const previous = target!.disabled;
    target!.disabled = true;

    try {
      const put = await call("PUT", ["admin", "top-brands"], {
        body: { brands: [{ offerId: "o1", cashback: "" }] },
      });
      expect(put.status).toBe(400);
      expect(put.body).toMatchObject({
        message: expect.stringMatching(/Disabled or missing offers/i),
      });
    } finally {
      target!.disabled = previous;
    }
  });
});

describe("offer admin search", () => {
  it("findAll > given search Shopee > then returns Shopee mock offers", async () => {
    const res = await call("GET", ["offer", "admin"], {
      query: { search: "Shopee", limit: "10", page: "1" },
    });
    expect(res.status).toBe(200);
    const body = res.body as {
      data: Array<{ offer_name_display?: string; offer_name: string }>;
      total: number;
    };
    expect(body.total).toBeGreaterThan(0);
    expect(
      body.data.some(
        (offer) =>
          offer.offer_name_display === "Shopee" ||
          offer.offer_name.toLowerCase().includes("shopee"),
      ),
    ).toBe(true);
  });
});

type MockQuestTaskState = {
  _id: string;
  config_revision?: number;
  reward_model?: "legacy_v1" | "task_v2";
  timezone?: "Asia/Bangkok";
  audience?: { kind: "all" } | { kind: "membership_tiers"; tier_ids: string[] };
  reward_caps?: {
    max_awards_per_user: number | null;
    max_referrals_per_user: number | null;
  };
  tasks: Array<Record<string, unknown>>;
};

function mockQuestTaskSaveBody(
  quest: MockQuestTaskState,
  tasks: Array<Record<string, unknown>>,
  rewardModel = quest.reward_model ?? "legacy_v1",
) {
  return {
    reward_model: rewardModel,
    expected_config_revision: Number(quest.config_revision ?? 0),
    timezone: quest.timezone ?? "Asia/Bangkok",
    audience: quest.audience ?? { kind: "all" },
    reward_caps: quest.reward_caps ?? {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
    tasks,
  };
}

function withoutTaskKeys(tasks: Array<Record<string, unknown>>) {
  return tasks.map(({ task_key: _taskKey, ...task }) => task);
}

describe("quest campaign management", () => {
  it("replaces edit banners through the dedicated campaign route and persists them on reload (#636)", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (
      list.body as Array<{
        _id: string;
        campaign_revision?: number;
        start_date: string;
        end_date: string;
        facebook_page: string;
        facebook_post: string;
        line: string;
        banner_en: string;
        banner_th: string;
        sub_banner_en: string;
        sub_banner_th: string;
      }>
    )[0];
    const original = { ...quest };
    let savedRevision = Number(quest.campaign_revision ?? 0);

    try {
      const save = await call(
        "PATCH",
        ["point", "admin-quest", quest._id, "campaign"],
        {
          body: {
            request_key: "quest-media:mock-edit-636",
            campaign_revision: savedRevision,
            expected_config_revision: 0,
            start_date: quest.start_date,
            end_date: quest.end_date,
            facebook_page: quest.facebook_page,
            facebook_post: quest.facebook_post,
            line: quest.line,
            banner_en: "uploads/quest-636/banner-en.png",
            banner_th: "uploads/quest-636/banner-th.png",
            sub_banner_en: "uploads/quest-636/sub-banner-en.png",
            sub_banner_th: "uploads/quest-636/sub-banner-th.png",
          },
        },
      );

      expect(save.status).toBe(200);
      savedRevision = Number(
        (save.body as { campaign_revision: number }).campaign_revision,
      );
      const reloaded = await call("GET", ["point", "admin-get-quest"]);
      expect(
        (
          reloaded.body as Array<{
            _id: string;
            banner_en: string;
            banner_th: string;
            sub_banner_en: string;
            sub_banner_th: string;
          }>
        ).find((item) => item._id === quest._id),
      ).toMatchObject({
        banner_en: "uploads/quest-636/banner-en.png",
        banner_th: "uploads/quest-636/banner-th.png",
        sub_banner_en: "uploads/quest-636/sub-banner-en.png",
        sub_banner_th: "uploads/quest-636/sub-banner-th.png",
      });
    } finally {
      await call("PATCH", ["point", "admin-quest", quest._id, "campaign"], {
        body: {
          request_key: "quest-media:mock-edit-636-restore",
          campaign_revision: savedRevision,
          expected_config_revision: 0,
          start_date: original.start_date,
          end_date: original.end_date,
          facebook_page: original.facebook_page,
          facebook_post: original.facebook_post,
          line: original.line,
          banner_en: original.banner_en,
          banner_th: original.banner_th,
          sub_banner_en: original.sub_banner_en,
          sub_banner_th: original.sub_banner_th,
        },
      });
    }
  });
});

describe("quest task management", () => {
  it("returns the effective-task catalog and server mutation capabilities", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as Array<{ _id: string; tasks: unknown[] }>)[0];

    const response = await call("GET", [
      "point",
      "admin-quest",
      quest._id,
      "effective-tasks",
    ]);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      contract_version: 1,
      quest_id: quest._id,
      catalog_source: "canonical",
      stored_task_count: quest.tasks.length,
      effective_task_count: quest.tasks.length,
      capabilities: {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_rewards: false,
        can_edit_presentation: true,
        can_create_revision: false,
        freeze_reason: "QUEST_ALREADY_STARTED",
      },
      revision_workflow: {
        workflow_enabled: false,
        task_v2_enabled: false,
        publish_ready: false,
        can_create_revision: false,
        can_publish: false,
        blockers: expect.arrayContaining([
          "QUEST_REVISION_WORKFLOW_DISABLED",
          "QUEST_TASK_V2_UNAVAILABLE",
          "QUEST_REVISION_PUBLISH_NOT_READY",
          "QUEST_REVISION_NOT_DRAFT",
        ]),
      },
      tasks: expect.arrayContaining([
        expect.objectContaining({
          task_kind: "brand_purchase",
          source: "quest_task",
          target: { kind: "purchase", required_purchases: 1 },
        }),
      ]),
    });
  });

  it("keeps an all-disabled stored task set canonical instead of exposing legacy fallbacks", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as MockQuestTaskState[])[0];
    const originalTasks = quest.tasks.map((task) => ({
      ...task,
      offer:
        typeof task.offer === "string"
          ? task.offer
          : (task.offer as { _id: string })._id,
    }));

    try {
      const first = originalTasks[0];
      const save = await call(
        "PATCH",
        ["point", "admin-quest", quest._id, "tasks"],
        {
          body: mockQuestTaskSaveBody(quest, [{ ...first, enabled: false }]),
        },
      );
      expect(save.status).toBe(200);

      const response = await call("GET", [
        "point",
        "admin-quest",
        quest._id,
        "effective-tasks",
      ]);
      expect(response.body).toMatchObject({
        catalog_source: "canonical",
        stored_task_count: 1,
        effective_task_count: 0,
        tasks: [],
      });
    } finally {
      const currentList = await call("GET", ["point", "admin-get-quest"]);
      const current = (currentList.body as MockQuestTaskState[]).find(
        (item) => item._id === quest._id,
      )!;
      await call("PATCH", ["point", "admin-quest", quest._id, "tasks"], {
        body: mockQuestTaskSaveBody(
          current,
          withoutTaskKeys(originalTasks),
          quest.reward_model,
        ),
      });
    }
  });

  it("round-trips the current Admin DTO, rehydrates provider ids, and mirrors offer points", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    expect(list.status).toBe(200);
    const quest = (list.body as MockQuestTaskState[])[0];
    const originalTasks = quest.tasks.map((task) => ({
      ...task,
      offer:
        typeof task.offer === "string"
          ? task.offer
          : (task.offer as { _id: string })._id,
    }));

    try {
      const save = await call(
        "PATCH",
        ["point", "admin-quest", quest._id, "tasks"],
        {
          body: mockQuestTaskSaveBody(quest, [
            {
              task_type: "brand_purchase",
              offer: "o1",
              points: 80,
              enabled: true,
              wording: "Shop at offer one",
              wording_en: "Shop at offer one",
              wording_th: "",
              notes: "",
            },
          ]),
        },
      );

      expect(save.status).toBe(200);
      const updated = save.body as MockQuestTaskState;
      expect(updated.config_revision).toBe(
        Number(quest.config_revision ?? 0) + 1,
      );
      expect(updated.tasks).toMatchObject([
        {
          task_key: expect.stringMatching(/^task_/),
          task_type: "brand_purchase",
          points: 80,
          extra_point: 80,
          offer_id: 1001,
          merchant_id: 2001,
          sort_order: 0,
        },
      ]);

      const offer = await call("GET", ["offer", "o1"]);
      expect((offer.body as { extra_point?: number }).extra_point).toBe(80);
    } finally {
      const currentList = await call("GET", ["point", "admin-get-quest"]);
      const current = (currentList.body as MockQuestTaskState[]).find(
        (item) => item._id === quest._id,
      )!;
      await call("PATCH", ["point", "admin-quest", quest._id, "tasks"], {
        body: mockQuestTaskSaveBody(
          current,
          withoutTaskKeys(originalTasks),
          quest.reward_model,
        ),
      });
    }
  });

  it("preserves typed referral and spend tasks in effective-task responses", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as MockQuestTaskState[])[0];
    const originalTasks = quest.tasks.map((task) => ({
      ...task,
      offer:
        typeof task.offer === "string"
          ? task.offer
          : (task.offer as { _id: string })._id,
    }));

    try {
      const save = await call(
        "PATCH",
        ["point", "admin-quest", quest._id, "tasks"],
        {
          body: mockQuestTaskSaveBody(
            quest,
            [
              {
                task_type: "friend_referral",
                completion_rule: "first_earning_conversion",
                points: 60,
                enabled: true,
                wording_en: "Invite a friend",
                wording_th: "ชวนเพื่อน",
                notes: "",
              },
              {
                task_type: "spend_target",
                spend_scope: "any_shop_via_ggc",
                target_thb_minor: 150_000,
                points: 100,
                enabled: true,
                wording_en: "Spend THB 1,500",
                wording_th: "",
                notes: "",
              },
            ],
            "task_v2",
          ),
        },
      );
      expect(save.status).toBe(200);
      const saved = save.body as MockQuestTaskState;
      expect(saved.tasks).toEqual([
        expect.objectContaining({
          task_key: expect.stringMatching(/^task_/),
          task_type: "friend_referral",
          completion_rule: "first_earning_conversion",
          points: 60,
        }),
        expect.objectContaining({
          task_key: expect.stringMatching(/^task_/),
          task_type: "spend_target",
          spend_scope: "any_shop_via_ggc",
          target_thb_minor: 150_000,
          points: 100,
        }),
      ]);

      const effective = await call("GET", [
        "point",
        "admin-quest",
        quest._id,
        "effective-tasks",
      ]);
      expect(effective.body).toMatchObject({
        config_revision: Number(quest.config_revision ?? 0) + 1,
        tasks: [
          {
            task_key: saved.tasks[0].task_key,
            task_kind: "friend_referral",
            target: {
              kind: "referral",
              completion_rule: "first_earning_conversion",
            },
          },
          {
            task_key: saved.tasks[1].task_key,
            task_kind: "spend_target",
            target: {
              kind: "spend_thb_minor",
              spend_scope: "any_shop_via_ggc",
              target_thb_minor: 150_000,
            },
          },
        ],
      });
    } finally {
      const currentList = await call("GET", ["point", "admin-get-quest"]);
      const current = (currentList.body as MockQuestTaskState[]).find(
        (item) => item._id === quest._id,
      )!;
      await call("PATCH", ["point", "admin-quest", quest._id, "tasks"], {
        body: mockQuestTaskSaveBody(
          current,
          withoutTaskKeys(originalTasks),
          quest.reward_model,
        ),
      });
    }
  });

  it("rejects duplicate task offers", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as MockQuestTaskState[])[0];

    const save = await call(
      "PATCH",
      ["point", "admin-quest", quest._id, "tasks"],
      {
        body: mockQuestTaskSaveBody(quest, [
          {
            task_type: "brand_purchase",
            offer: "o1",
            points: 50,
            enabled: true,
            wording_en: "First",
          },
          {
            task_type: "brand_purchase",
            offer: "o1",
            points: 60,
            enabled: true,
            wording_en: "Second",
          },
        ]),
      },
    );

    expect(save.status).toBe(400);
  });

  it("rejects stale task config revisions", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as MockQuestTaskState[])[0];
    const response = await call(
      "PATCH",
      ["point", "admin-quest", quest._id, "tasks"],
      {
        body: {
          ...mockQuestTaskSaveBody(quest, quest.tasks),
          expected_config_revision: Number(quest.config_revision ?? 0) + 1,
        },
      },
    );

    expect(response).toMatchObject({
      status: 409,
      body: { code: "QUEST_CONFIG_REVISION_CONFLICT" },
    });
  });

  it("round-trips reward saves with automatic distribution settings", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as Array<{ _id: string }>)[0];

    const save = await call(
      "PATCH",
      ["point", "admin-quest", quest._id, "rewards"],
      {
        body: {
          reward_distribution_mode: "after_days",
          reward_distribution_delay_days: 7,
          rewards: [
            { rank: 1, reward: 1200, currency: "THB" },
            { rank: 2, reward: 800, currency: "THB" },
          ],
        },
      },
    );

    expect(save.status).toBe(200);
    expect(save.body).toMatchObject({
      reward_distribution_mode: "after_days",
      reward_distribution_delay_days: 7,
      reward_distribution_scheduled_at: "2026-07-07T00:00:00.000Z",
      rewards: [
        { rank: 1, reward: 1200, currency: "THB" },
        { rank: 2, reward: 800, currency: "THB" },
      ],
    });
  });

  it("returns a quest leaderboard response for the admin Quest page", async () => {
    const list = await call("GET", ["point", "admin-get-quest"]);
    const quest = (list.body as Array<{ _id: string }>)[0];

    const res = await call("GET", [
      "point",
      "admin-quest",
      quest._id,
      "leaderboard",
    ]);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      data_source: "quest_range",
      quest: { _id: quest._id },
      rewards: expect.arrayContaining([
        { rank: 1, reward: 1200, currency: "THB" },
      ]),
    });
    expect((res.body as { data: unknown[] }).data.length).toBeGreaterThan(0);
  });

  it("creates an idempotent future revision draft and keeps mock publication default-off", async () => {
    vi.stubEnv("NEXT_PUBLIC_MOCK_QUEST_REVISION_WORKFLOW_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_MOCK_QUEST_TASK_V2_ENABLED", "true");
    const list = await call("GET", ["point", "admin-get-quest"]);
    const source = (
      list.body as Array<{
        _id: string;
        campaign_revision?: number;
        config_revision?: number;
      }>
    )[0];
    const body = {
      request_key: "quest-revision:mock-2031-08",
      expected_campaign_revision: Number(source.campaign_revision ?? 0),
      expected_config_revision: Number(source.config_revision ?? 0),
      start_date: "2031-08-01T02:00:00.000Z",
      end_date: "2031-08-31T16:59:00.000Z",
      reason: "Prepare the next mock campaign.",
    };

    const created = await call(
      "POST",
      ["point", "admin-quest", source._id, "revisions"],
      { body },
    );
    const replay = await call(
      "POST",
      ["point", "admin-quest", source._id, "revisions"],
      { body },
    );

    expect(created.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(created.body).toMatchObject({
      quest: {
        publication_status: "draft",
        revision_of: source._id,
        reward_model: "task_v2",
      },
      revision_workflow: {
        workflow_enabled: true,
        publish_ready: false,
        can_publish: false,
      },
    });
    expect((replay.body as { quest: { _id: string } }).quest._id).toBe(
      (created.body as { quest: { _id: string } }).quest._id,
    );
    const replacement = await call(
      "POST",
      ["point", "admin-quest", source._id, "revisions"],
      {
        body: {
          ...body,
          request_key: "quest-revision:mock-2031-08-replacement",
        },
      },
    );
    expect(
      (replacement.body as { quest: { revision_number: number } }).quest
        .revision_number,
    ).toBe(
      (created.body as { quest: { revision_number: number } }).quest
        .revision_number + 1,
    );

    const capabilities = await call("GET", [
      "point",
      "admin-quest-capabilities",
    ]);
    expect(capabilities.body).toEqual({
      revision_workflow_enabled: true,
      direct_create_enabled: false,
    });
    const directCreate = await call("POST", ["point", "create-quest"], {
      body: {
        start_date: "2031-09-01T02:00:00.000Z",
        end_date: "2031-09-30T16:59:00.000Z",
      },
    });
    expect(directCreate).toMatchObject({
      status: 409,
      body: { code: "QUEST_DIRECT_CREATE_DISABLED" },
    });

    const revision = (created.body as { quest: MockQuestTaskState }).quest;
    const revisionId = revision._id;
    const clearTasks = await call(
      "PATCH",
      ["point", "admin-quest", revisionId, "tasks"],
      { body: mockQuestTaskSaveBody(revision, [], "task_v2") },
    );
    expect(clearTasks.status).toBe(200);
    const effective = await call("GET", [
      "point",
      "admin-quest",
      revisionId,
      "effective-tasks",
    ]);
    expect(effective.body).toMatchObject({
      catalog_source: "none",
      stored_task_count: 0,
      effective_task_count: 0,
      tasks: [],
    });

    const publish = await call("POST", [
      "point",
      "admin-quest",
      revisionId,
      "publish",
    ]);
    expect(publish.status).toBe(503);
    expect(publish.body).toMatchObject({
      code: "QUEST_REVISION_PUBLISH_NOT_READY",
    });
  });
});

describe("mock credit score detail", () => {
  it("returns null with 200 for unknown users so detail pages avoid browser 404 noise", async () => {
    const res = await call("GET", [
      "admin",
      "credit-scores",
      "000000000000000000009101",
    ]);

    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });
});

describe("PUT offer/user persistence", () => {
  it("returns 404 for an unknown offer id", async () => {
    const res = await call("PUT", ["offer", "does-not-exist"], {
      body: { offer_name_display: "X" },
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 for an unknown user id", async () => {
    const res = await call("PUT", ["user", "does-not-exist"], {
      body: { gender: "x" },
    });
    expect(res.status).toBe(404);
  });

  it("persists a PUT to an existing offer", async () => {
    await call("PUT", ["offer", "o1"], {
      body: { offer_name_display: "Renamed" },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as { offer_name_display?: string };
    expect(body.offer_name_display).toBe("Renamed");
  });
});

describe("add-conversion contract parity", () => {
  // #3114 S1: the real POST /admin/add-conversion answers 410
  // ADD_CONVERSION_FROZEN for every body, so the mock must not keep creating
  // rows a production admin can no longer create.
  it("refuses like the real endpoint: 410 ADD_CONVERSION_FROZEN, and no row appears", async () => {
    const orderId = `mock-contract-${Date.now()}`;
    const before = await call("GET", ["admin", "created-conversions"], {
      query: { limit: "1000" },
    });
    const refused = await call("POST", ["admin", "add-conversion"], {
      body: {
        offer_id: 1001,
        user: "u1",
        order_id: orderId,
        sale_amount: 500,
        payout: 25,
        currency: "THB",
        remark: "review me",
      },
    });

    expect(refused.status).toBe(410);
    expect(refused.body).toEqual(
      expect.objectContaining({
        code: "ADD_CONVERSION_FROZEN",
        message: expect.stringMatching(/partner records/i),
      }),
    );
    const after = await call("GET", ["admin", "created-conversions"], {
      query: { limit: "1000" },
    });
    const ids = (body: unknown) =>
      (body as { data: Array<{ adv_sub2?: string }> }).data.map(
        (row) => row.adv_sub2,
      );
    expect(ids(after.body)).not.toContain(orderId);
    expect(ids(after.body)).toEqual(ids(before.body));
  });

  it("does not invent editable status fields on the provider refresh route", async () => {
    const before = await call("GET", ["admin", "conversion-all"], {
      query: { limit: "1" },
    });
    const rowBefore = (
      before.body as {
        data: Array<{
          conversion_id: number;
          conversion_status: string;
          payout: string;
        }>;
      }
    ).data[0];

    const refreshed = await call(
      "PATCH",
      ["admin", "update-conversion", String(rowBefore.conversion_id)],
      { body: { conversion_status: "approved", payout: 999999 } },
    );
    const after = await call("GET", ["admin", "conversion-all"], {
      query: { limit: "1" },
    });

    expect(refreshed.status).toBe(200);
    const rowAfter = (
      after.body as {
        data: Array<{
          conversion_id: number;
          conversion_status: string;
          payout: string;
        }>;
      }
    ).data[0];
    expect(rowAfter.conversion_id).toBe(rowBefore.conversion_id);
    expect(rowAfter.conversion_status).toBe(rowBefore.conversion_status);
    expect(rowAfter.payout).toBe(rowBefore.payout);
  });

  it("gives the same refusal for an incomplete body, not a validation error", async () => {
    const missingUser = await call("POST", ["admin", "add-conversion"], {
      body: { order_id: "order-without-user" },
    });
    const missingOrder = await call("POST", ["admin", "add-conversion"], {
      body: { user: "u1" },
    });

    expect(missingUser.status).toBe(410);
    expect(missingOrder.status).toBe(410);
  });
});

describe("withdraw detail user", () => {
  it("exposes username on the detail user (read-only identity)", async () => {
    const res = await call("POST", ["withdraw", "list-check-admin", "u1"]);
    expect(res.status).toBe(200);
    const body = res.body as { user: { username?: string } };
    expect(body.user.username).toBe("alice_smith_1");
  });

  it("returns an unknown user's fallback and overlays later profile edits", async () => {
    const userId = "lint-spread-regression-user";
    const initial = await call("POST", [
      "withdraw",
      "list-check-admin",
      userId,
    ]);
    expect(initial.status).toBe(200);
    expect((initial.body as { user: { _id: string } }).user._id).toBe(userId);

    const update = await call("POST", ["withdraw", "update-withdraw-user"], {
      body: { userId, fullName: "  Spread Regression  " },
    });
    expect(update.status).toBe(200);

    const updated = await call("POST", [
      "withdraw",
      "list-check-admin",
      userId,
    ]);
    // As the API does (#5314): a saved `fullName` is the member's username.
    expect((updated.body as { user: { username: string } }).user.username).toBe(
      "Spread Regression",
    );
  });

  // #5314: as the API does, a profile save's `fullName` is stored as the
  // username, and a blank one leaves the username as it is.
  it("stores a profile save's fullName as the username, and ignores a blank one (#5314)", async () => {
    type DetailUser = { user: { username?: string; gender?: string } };
    await call("POST", ["withdraw", "update-withdraw-user"], {
      body: { userId: "u1", fullName: "   ", gender: "Female" },
    });
    const blank = await call("POST", ["withdraw", "list-check-admin", "u1"]);
    expect((blank.body as DetailUser).user.username).toBe("alice_smith_1");
    expect((blank.body as DetailUser).user.gender).toBe("Female");

    await call("POST", ["withdraw", "update-withdraw-user"], {
      body: { userId: "u1", fullName: " alice.s " },
    });
    const renamed = await call("POST", ["withdraw", "list-check-admin", "u1"]);
    expect((renamed.body as DetailUser).user.username).toBe("alice.s");
  });
});

describe("update-offer competitor_rates", () => {
  it("persists Shopback JSON on cashback PATCH", async () => {
    const rates = [
      {
        platform: "shopback",
        net_rate_percent: 8,
        as_of: "2026-08-31",
        caveat: "in_app_only",
      },
    ];
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: { competitor_rates: JSON.stringify(rates) },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as { competitor_rates?: unknown };
    expect(body.competitor_rates).toEqual(rates);
  });
});

describe("update-offer upsize Max cap currency (#4365)", () => {
  type UpsizeCap = {
    upsize_max_cap?: number | null;
    upsize_max_cap_currency?: string | null;
  };

  /** Runs `work` with mock offer `id` set to `currency`, then restores it. */
  async function withProgramCurrency(
    id: string,
    currency: string,
    work: () => Promise<void>,
  ) {
    const { mockOffers } = await import("@/app/api/mock/data");
    const target = mockOffers.find((offer) => offer._id === id) as
      { currency?: string; upsize_max_cap?: number | null } | undefined;
    expect(target).toBeTruthy();
    const previous = {
      currency: target!.currency,
      cap: target!.upsize_max_cap,
    };
    target!.currency = currency;
    try {
      await work();
    } finally {
      target!.currency = previous.currency;
      target!.upsize_max_cap = previous.cap;
    }
  }

  it("takes the cap with THB on a THB program and stores no currency, as the API does", async () => {
    // o6 is a THB program in the mock data.
    const res = await call("PATCH", ["admin", "update-offer", "o6"], {
      body: { upsize_max_cap: "500", upsize_max_cap_currency: "thb" },
    });
    expect(res.status).toBe(200);
    const offer = (await call("GET", ["offer", "o6"])).body as UpsizeCap;
    expect(offer.upsize_max_cap).toBe(500);
    expect(offer).not.toHaveProperty("upsize_max_cap_currency");
  });

  // Review round 2, finding 1: a VND purchase is paid out in USD.
  it("takes USD on a VND program and refuses VND, as the API does", async () => {
    await withProgramCurrency("o4", "VND", async () => {
      const refused = await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap: "100000", upsize_max_cap_currency: "VND" },
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(
        "Use USD for this program's upsize Max cap: its purchases are paid out in USD.",
      );
      const saved = await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap: "100000", upsize_max_cap_currency: "USD" },
      });
      expect(saved.status).toBe(200);
      const offer = (await call("GET", ["offer", "o4"])).body as UpsizeCap;
      expect(offer.upsize_max_cap).toBe(100000);
      expect(offer).not.toHaveProperty("upsize_max_cap_currency");
    });
  });

  it("refuses USD on a THB program and changes nothing, as the API does", async () => {
    const before = (await call("GET", ["offer", "o6"])).body as UpsizeCap;
    const res = await call("PATCH", ["admin", "update-offer", "o6"], {
      body: { upsize_max_cap: "10", upsize_max_cap_currency: "USD" },
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(
      "Use THB for this program's upsize Max cap: its purchases are paid out in THB.",
    );
    const after = (await call("GET", ["offer", "o6"])).body as UpsizeCap;
    expect(after.upsize_max_cap).not.toBe(10);
    expect(after.upsize_max_cap).toEqual(before.upsize_max_cap);
  });

  it("refuses a currency that is not three letters and changes nothing", async () => {
    await call("PATCH", ["admin", "update-offer", "o5"], {
      body: { upsize_max_cap: "800", upsize_max_cap_currency: "THB" },
    });
    const res = await call("PATCH", ["admin", "update-offer", "o5"], {
      body: { upsize_max_cap: "900", upsize_max_cap_currency: "TH1" },
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(
      "Pick a currency for the upsize Max cap, e.g. THB.",
    );
    const offer = (await call("GET", ["offer", "o5"])).body as UpsizeCap;
    expect(offer.upsize_max_cap).toBe(800);
  });

  // Review round 5, finding L1: a positive cap sent with no currency comes
  // from a page loaded before both upsize saves sent one, so its number may
  // be in the wrong currency. Refused with the API's code and words.
  it("refuses a positive cap sent with no currency, with the API's code and reload words, and changes nothing", async () => {
    await withProgramCurrency("o4", "VND", async () => {
      await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap: "25", upsize_max_cap_currency: "USD" },
      });
      const res = await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap: "140000" },
      });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        code: "UPSIZE_MAX_CAP_CURRENCY_REQUIRED",
        message:
          "This page is out of date. Reload it, check the upsize Max cap against the currency it shows, then save again.",
      });
      const offer = (await call("GET", ["offer", "o4"])).body as UpsizeCap;
      expect(offer.upsize_max_cap).toBe(25);
    });
  });

  it.each([
    ["0", 0],
    ["", null],
  ])(
    "takes a cap of %j with no currency, as no upsize cap needs none",
    async (sent, stored) => {
      await withProgramCurrency("o4", "VND", async () => {
        const res = await call("PATCH", ["admin", "update-offer", "o4"], {
          body: { upsize_max_cap: sent },
        });
        expect(res.status).toBe(200);
        const offer = (await call("GET", ["offer", "o4"])).body as UpsizeCap;
        expect(offer.upsize_max_cap).toBe(stored);
      });
    },
  );

  // Review round 5, finding L4 (mutant R5-17): a currency sent alone is
  // checked against the stored cap, as the API does.
  it("refuses VND sent alone against the stored positive cap of a VND program, and names USD", async () => {
    await withProgramCurrency("o4", "VND", async () => {
      const saved = await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap: "500", upsize_max_cap_currency: "USD" },
      });
      expect(saved.status).toBe(200);

      const refused = await call("PATCH", ["admin", "update-offer", "o4"], {
        body: { upsize_max_cap_currency: "VND" },
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(
        "Use USD for this program's upsize Max cap: its purchases are paid out in USD.",
      );
    });
  });
});

// #4969 review round 1, finding 7: the parent card's "same shape" rule. The
// mock takes the GoGoCash fee mode as the API does: auto or manual is stored
// and comes back on the program read, a save that sends none leaves it, and
// any other value (null too) is the API's 400 and changes nothing.
describe("update-offer GoGoCash fee mode (#4969)", () => {
  type FeeModeRead = { fee_mode?: unknown; commission_store?: unknown };
  const PROGRAM = "o3";
  let snapshot: Record<string, unknown> = {};

  const stored = async () => {
    const { mockOffers } = await import("@/app/api/mock/data");
    const target = mockOffers.find((offer) => offer._id === PROGRAM);
    expect(target).toBeTruthy();
    return target as unknown as Record<string, unknown>;
  };
  const read = async () =>
    (await call("GET", ["offer", "admin", PROGRAM])).body as FeeModeRead;

  beforeEach(async () => {
    snapshot = { ...(await stored()) };
  });
  afterEach(async () => {
    const target = await stored();
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, snapshot);
  });

  it("stores Manual with the Cashback save and returns it on the program read", async () => {
    expect(await read()).not.toHaveProperty("fee_mode");

    const res = await call("PATCH", ["admin", "update-offer", PROGRAM], {
      body: { commission_store: "3", fee_mode: "manual" },
    });

    expect(res.status).toBe(200);
    expect(await read()).toMatchObject({
      fee_mode: "manual",
      commission_store: 3,
    });
  });

  it("leaves the stored mode alone on a save that sends none, and takes Auto back", async () => {
    await call("PATCH", ["admin", "update-offer", PROGRAM], {
      body: { fee_mode: "manual" },
    });
    await call("PATCH", ["admin", "update-offer", PROGRAM], {
      body: { max_cap: "25" },
    });
    expect((await read()).fee_mode).toBe("manual");

    await call("PATCH", ["admin", "update-offer", PROGRAM], {
      body: { fee_mode: "auto" },
    });
    expect((await read()).fee_mode).toBe("auto");
  });

  it.each([null, "", "Manual", "fixed", 7])(
    "refuses a mode of %j with the API's 400 and changes nothing",
    async (mode) => {
      const before = await read();

      const res = await call("PATCH", ["admin", "update-offer", PROGRAM], {
        body: { commission_store: "9", fee_mode: mode },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        statusCode: 400,
        message: "fee_mode must be one of the following values: auto, manual",
      });
      const after = await read();
      expect(after.fee_mode).toBe(before.fee_mode);
      expect(after.commission_store).toBe(before.commission_store);
    },
  );
});

describe("update-offer numeric guard", () => {
  it("ignores a non-numeric commission_store instead of storing NaN", async () => {
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: { commission_store: "7" },
    });
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: { commission_store: "null" },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as { commission_store?: unknown };
    expect(body.commission_store).toBe(7);
  });
});

describe("update-offer lookup slug", () => {
  it("persists an edited lookup_value (trimmed)", async () => {
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: { lookup_value: "  custom_slug_th  " },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as { lookup_value?: string };
    expect(body.lookup_value).toBe("custom_slug_th");
  });
});

// #1203 — mock update-offer used to ignore tracking_link, so local admin
// "Save changes" looked successful while the URL snapped back on refresh.
describe("update-offer partner tracking (#1203)", () => {
  it("persists tracking_link and deeplink_store_id", async () => {
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: {
        tracking_link: "https://invl.me/clnovxq",
        deeplink_store_id: "global",
        affiliate_network_id: "involve_asia",
      },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as {
      tracking_link?: string;
      deeplink_store_id?: string;
    };
    expect(body.tracking_link).toBe("https://invl.me/clnovxq");
    expect(body.deeplink_store_id).toBe("global");
  });
});

describe("update-offer product types — pay-in", () => {
  it("persists pay_in, amount, and currency for a cash product line", async () => {
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: {
        product_types: JSON.stringify([
          { name: "Gift card", pay_in: "cash", amount: 50, currency: "USD" },
        ]),
      },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as {
      product_types?: Array<Record<string, unknown>>;
    };
    const row = body.product_types?.[0];
    expect(row?.pay_in).toBe("cash");
    expect(row?.amount).toBe(50);
    expect(row?.currency).toBe("USD");
  });

  it("defaults pay_in to 'cashback' when omitted", async () => {
    await call("PATCH", ["admin", "update-offer", "o1"], {
      body: {
        product_types: JSON.stringify([
          { name: "Electronics", commission_info: "7" },
        ]),
      },
    });
    const res = await call("GET", ["offer", "o1"]);
    const body = res.body as {
      product_types?: Array<Record<string, unknown>>;
    };
    expect(body.product_types?.[0]?.pay_in).toBe("cashback");
  });
});

describe("offer/admin curation status filter (#2263)", () => {
  const listStatuses = async (query?: Record<string, string>) => {
    const res = await call("GET", ["offer", "admin"], { query });
    const body = res.body as { data: Array<{ status?: string }> };
    return body.data.map((offer) => offer.status ?? "approved");
  };

  it("returns every offer when no status is asked for", async () => {
    const all = await listStatuses();
    expect(all.length).toBeGreaterThan(0);
  });

  it("narrows to the awaiting-review offers the ops alert links to", async () => {
    const pending = await listStatuses({
      status: "pending_review",
      limit: "500",
    });
    expect(pending.length).toBeGreaterThan(0);
    expect(new Set(pending)).toEqual(new Set(["pending_review"]));
  });

  // The API assigns `filter.status` straight through
  // (`offer.service.ts` — `filter.status = adminFilters.status`), so an
  // unrecognised value matches nothing. The mock mirrors that rather than
  // being lenient; the console strips an unknown `?status=` before it can be
  // sent, so this is unreachable through the UI and only matters for a
  // hand-typed request.
  it("returns nothing for a status the API would not recognise, as the API does", async () => {
    expect(await listStatuses({ status: "pending", limit: "500" })).toEqual([]);
  });
});

/**
 * #2263 — the bell's offers half has to point at rows the review screen can
 * actually open.
 *
 * `mockOffers` used to be uniformly approved, so the bell took a positional
 * slice off the front of the catalogue. Now that offers carry a real `status`
 * and `GET /offer/admin?status=pending_review` honours it, a positional slice
 * hands out approved rows: the notification says "pending review" and the
 * screen behind it says the submission is no longer in the queue.
 */
describe("mock notification bell — offers awaiting review", () => {
  const inbox = async () => {
    const res = await call("GET", ["admin", "notifications"], {
      query: { filter: "all", limit: "50" },
    });
    expect(res.status).toBe(200);
    return (
      res.body as {
        items: { kind: string; entityId: string; href: string }[];
      }
    ).items;
  };

  it("surfaces offer notifications at all, instead of burying them behind withdrawals", async () => {
    const items = await inbox();
    // Exactly the configured count, not merely "some": a later change that
    // pushes one of the two back outside the slice should turn this red.
    expect(items.filter((i) => i.kind === "offer_pending_review")).toHaveLength(
      2,
    );
  });

  it("every offer it advertises is really awaiting review", async () => {
    const items = await inbox();
    const advertised = items
      .filter((i) => i.kind === "offer_pending_review")
      .map((i) => i.entityId);

    const listed = await call("GET", ["offer", "admin"], {
      query: { status: "pending_review", limit: "500" },
    });
    const ids = new Set(
      (listed.body as { data: { _id: string }[] }).data.map((o) => o._id),
    );

    expect(advertised.length).toBeGreaterThan(0);
    for (const id of advertised) expect(ids.has(id)).toBe(true);
  });
});

describe("held conversions (money operations)", () => {
  it("GET /admin/money-operations/held-conversions > then the list the dashboard's Needs you today reads", async () => {
    const res = await call("GET", [
      "admin",
      "money-operations",
      "held-conversions",
    ]);
    expect(res.status).toBe(200);
    const body = res.body as {
      rows: { held_since: string | null; currency: string | null }[];
      total: number;
      truncated: boolean;
      payout_by_currency: Record<string, string>;
    };
    expect(body.total).toBe(body.rows.length);
    expect(body.total).toBeGreaterThan(0);
    expect(body.truncated).toBe(false);
    for (const row of body.rows) expect(row.held_since).toMatch(/^\d{4}-/);
    expect(Object.keys(body.payout_by_currency)).toEqual(["THB"]);
  });
});

describe("admin create programme (#3825)", () => {
  it("POST /offer > given a request that asks for a live programme with extra store > then the mock creates it switched off, as the API does", async () => {
    const res = await call("POST", ["offer"], {
      body: {
        brand_name: "Create Probe Brand",
        affiliate_tracking_link: "https://example.com/create-probe",
        disabled: "false",
        extra_store: "true",
      },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ disabled: true, extra_store: false });
  });
});

describe("admin fee rate (withdrawal processing time)", () => {
  it("GET /admin/get-fee-rate > then the mock row carries the processing days, so mock mode shows the inputs", async () => {
    const res = await call("GET", ["admin", "get-fee-rate"]);
    expect(res.status).toBe(200);
    const [fee] = res.body as Array<Record<string, unknown>>;
    expect(fee).toMatchObject({
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    });
  });
});

// #6834 step 3: the admin no longer sets who can use GoGoSpend, so mock mode
// lists GoGoCompare only and refuses every write to the other product key,
// which the API keeps for installed app builds until a later step.
describe("mock product access after the GoGoSpend removal (#6834 step 3)", () => {
  const MEMBER = "665f0c0ffee00000000000a1";

  it("GET /admin/product-access > then it lists GoGoCompare only", async () => {
    const res = await call("GET", ["admin", "product-access"]);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body as Record<string, unknown>)).toEqual([
      "compare",
    ]);
  });

  it.each([
    ["PATCH", ["admin", "product-access", "spend"], { mode: "everyone" }],
    ["GET", ["admin", "product-access", "spend", "grants"], undefined],
    [
      "POST",
      ["admin", "product-access", "spend", "grants"],
      { user_id: MEMBER },
    ],
    [
      "DELETE",
      ["admin", "product-access", "spend", "grants", MEMBER],
      undefined,
    ],
  ] as const)(
    "%s a spend path > then it answers an unknown product, and writes nothing",
    async (method, path, body) => {
      const res = await call(method, [...path], { body });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: "Unknown product" });
    },
  );

  it("PATCH /admin/product-access/compare > then the write still works, so only the retired product is refused", async () => {
    const res = await call("PATCH", ["admin", "product-access", "compare"], {
      body: { mode: "allowlist" },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ product: "compare", mode: "allowlist" });
  });

  it("PATCH /admin/app-chrome > given a spend feature and badge > then neither is written, and GoGoCompare's is", async () => {
    const res = await call("PATCH", ["admin", "app-chrome"], {
      body: {
        market: "TH",
        features: { spend: "live", compare: "live" },
        feature_badges: { spend: "beta", compare: "beta" },
      },
    });
    expect(res.status).toBe(200);
    const { recorded } = res.body as {
      recorded: Array<{ market: string; slot: string }>;
    };
    const slots = recorded
      .filter((row) => row.market === "TH")
      .map((row) => row.slot);
    expect(slots).toContain("feature.compare");
    expect(slots).not.toContain("feature.spend");
  });
});
