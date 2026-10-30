import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_DESCRIPTION_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
} from "@gogocash/contracts";

import { mockAdminUsers } from "@/app/api/mock/data";
import {
  __resetMockAdminV2SettingsInboxStoreForTest,
  tryMockAdminV2SettingsInboxStoreRequest,
} from "@/lib/mockAdminV2SettingsInboxStore";
import {
  __resetMockLegalDocumentsForTest,
  tryMockLegalDocumentsRequest,
} from "@/lib/mockLegalDocuments";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

/**
 * The Phase 6 mock (#4380) called directly: each drawn state, the refusals by
 * role, the checks the API makes, and the stores the writes change. A route
 * the module does not own answers null.
 */

type Answer = ReturnType<typeof tryMockAdminV2SettingsInboxStoreRequest>;
type Body = Record<string, unknown>;

const call = (
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  role = "super_admin",
) =>
  tryMockAdminV2SettingsInboxStoreRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });

function answer(result: Answer): NonNullable<Answer> {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
}

function setState(key: string, state: "empty" | "error" | "refused") {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `${key}:${state}`);
}

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const d1 = "665f0c0ffee00000000000d1";
const d2 = "665f0c0ffee00000000000d2";
const d3 = "665f0c0ffee00000000000d3";
const d4 = "665f0c0ffee00000000000d4";
const d5 = "665f0c0ffee00000000000d5";
const e1 = "665f0c0ffee00000000000e1";
const e2 = "665f0c0ffee00000000000e2";
const e3 = "665f0c0ffee00000000000e3";

describe("Admin v2 Phase 6 mock: behaviour (#4380)", () => {
  beforeEach(() => {
    __resetMockAdminV2SettingsInboxStoreForTest();
    __resetMockLegalDocumentsForTest();
    __resetRolesForTest();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the error envelope", () => {
    setState("store-orders", "refused");
    const refused = answer(call("GET", "admin/commerce/orders"));
    expect(refused.status).toBe(403);
    expect(Object.keys(refused.body as Body).sort()).toEqual([
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);
    setState("shop-slug-check", "error");
    const failed = answer(
      call("GET", "admin/catalog/shops/slug-check", {
        slug: "x",
        brand_id: "cs1",
      }),
    );
    expect(failed.status).toBe(500);
    expect((failed.body as Body).path).toBe(
      "/admin/catalog/shops/slug-check?slug=[redacted]&brand_id=[redacted]",
    );
  });

  it("orders: rows newest first, with history steps, actors and member names", () => {
    const rows = answer(call("GET", "admin/commerce/orders")).body as Body[];
    expect(rows.map((row) => row._id)).toEqual([d2, d1, d3, d4, d5]);
    const sent = rows.find((row) => row._id === d3)!;
    const steps = sent.history as Body[];
    expect(steps.map((step) => step.step)).toEqual([
      "made",
      "paid",
      "packing",
      "sent",
    ]);
    expect(steps.map((step) => (step.actor as Body).kind)).toEqual([
      "member",
      "system",
      "admin",
      "admin",
    ]);
    expect(steps[3]).toMatchObject({
      actor: { label: "mod@gogocash.co" },
      note: "Sent with Kerry, tracking TH123456789",
    });
    expect(rows.find((row) => row._id === d1)!.memberName).toEqual({
      displayName: "somchai.k",
      source: "username",
    });
    expect(rows.find((row) => row._id === d5)!.memberName).toEqual({
      displayName: null,
      source: null,
    });
  });

  it("orders: the status filter and the limit", () => {
    const ids = (query: Record<string, string>) =>
      (answer(call("GET", "admin/commerce/orders", query)).body as Body[]).map(
        (row) => row._id,
      );
    expect(ids({ status: "refunded" })).toEqual([d4]);
    expect(ids({ limit: "2" })).toHaveLength(2);
    expect(ids({ limit: "500" })).toHaveLength(5);
    const shipped = answer(
      call("GET", "admin/commerce/orders", { status: "shipped" }),
    );
    expect(shipped.status).toBe(400);
    expect((shipped.body as Body).message).toBe(
      "The status you provided is not valid.",
    );
  });

  it("orders: the empty, error and refused states", () => {
    setState("store-orders", "empty");
    expect(answer(call("GET", "admin/commerce/orders")).body).toEqual([]);
    setState("store-orders", "error");
    expect(answer(call("GET", "admin/commerce/orders")).status).toBe(500);
    setState("store-orders", "refused");
    const refused = answer(call("GET", "admin/commerce/orders"));
    expect(refused.status).toBe(403);
    expect((refused.body as Body).message).toBe(FORBIDDEN);
  });

  it("order status: processing adds a packing step by the admin", () => {
    const result = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing" },
      ),
    );
    expect(result.status).toBe(200);
    const row = result.body as Body;
    expect(row.status).toBe("processing");
    const steps = row.history as Body[];
    expect(steps).toHaveLength(3);
    expect(steps[2]).toMatchObject({
      step: "packing",
      actor: {
        kind: "admin",
        admin_id: "mock-admin",
        label: "mock-admin@gogocash.co",
      },
      note: null,
    });
  });

  it("order status: fulfilled stamps the time, keeps the note and adds a sent step", () => {
    const result = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "fulfilled", admin_note: "Kerry TH1" },
      ),
    );
    expect(result.status).toBe(200);
    const row = result.body as Body;
    expect(typeof row.fulfilled_at).toBe("string");
    expect(row.admin_note).toBe("Kerry TH1");
    const steps = row.history as Body[];
    expect(steps[steps.length - 1]).toMatchObject({
      step: "sent",
      note: "Kerry TH1",
    });
  });

  it("order status: cancelling an unpaid order marks its payment failed", () => {
    const result = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d2}/status`,
        {},
        { status: "cancelled" },
      ),
    );
    expect(result.status).toBe(200);
    const row = result.body as Body;
    expect(row.payment_status).toBe("failed");
    const steps = row.history as Body[];
    expect(steps[steps.length - 1]).toMatchObject({ step: "cancelled" });
  });

  it("order status: processing needs a paid order", () => {
    const result = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d2}/status`,
        {},
        { status: "processing" },
      ),
    );
    expect(result.status).toBe(400);
    expect((result.body as Body).message).toBe(
      "Only paid orders can move to processing",
    );
  });

  it("order status: refunding a paid order marks its payment refunded", () => {
    const result = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d3}/status`,
        {},
        { status: "refunded" },
      ),
    );
    expect(result.status).toBe(200);
    expect((result.body as Body).payment_status).toBe("refunded");
  });

  it("order status: a refund of a refunded order and a cancel of a paid order are refused", () => {
    const refund = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d4}/status`,
        {},
        { status: "refunded" },
      ),
    );
    expect(refund.status).toBe(400);
    expect((refund.body as Body).message).toBe(
      "Only paid orders can be refunded",
    );
    const cancel = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d5}/status`,
        {},
        { status: "cancelled" },
      ),
    );
    expect(cancel.status).toBe(400);
    expect((cancel.body as Body).message).toBe(
      "Only unpaid pending orders can be cancelled",
    );
  });

  it("order status: the body and the order id are checked with the API's words", () => {
    const shipped = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "shipped" },
      ),
    );
    expect(shipped.status).toBe(400);
    expect((shipped.body as Body).message).toBe(
      "status must be one of the following values: processing, fulfilled, cancelled, refunded",
    );
    const long = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing", admin_note: "x".repeat(1001) },
      ),
    );
    expect(long.status).toBe(400);
    expect((long.body as Body).message).toBe(
      "admin_note must be shorter than or equal to 1000 characters",
    );
    const badId = answer(
      call(
        "PUT",
        "admin/commerce/orders/co1/status",
        {},
        { status: "processing" },
      ),
    );
    expect(badId.status).toBe(400);
    expect((badId.body as Body).message).toBe(
      "The order id you provided is not valid.",
    );
    const missing = answer(
      call(
        "PUT",
        "admin/commerce/orders/665f0c0ffee00000000000ff/status",
        {},
        { status: "processing" },
      ),
    );
    expect(missing.status).toBe(404);
    expect((missing.body as Body).message).toBe("Order not found");
  });

  it("order status: only approver and up with orders:manage may change an order", () => {
    for (const role of ["editor", "accountant"]) {
      const refused = answer(
        call(
          "PUT",
          `admin/commerce/orders/${d1}/status`,
          {},
          { status: "processing" },
          role,
        ),
      );
      expect(refused.status, role).toBe(403);
      expect((refused.body as Body).message, role).toBe(FORBIDDEN);
    }
    const allowed = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing" },
        "admin",
      ),
    );
    expect(allowed.status).toBe(200);
  });

  it("order status: the error state keeps the order as it was; empty is ignored", () => {
    setState("store-order-status", "error");
    const failed = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing" },
      ),
    );
    expect(failed.status).toBe(500);
    const rows = answer(call("GET", "admin/commerce/orders")).body as Body[];
    expect(rows.find((row) => row._id === d1)!.status).toBe("paid");
    setState("store-order-status", "empty");
    const ignored = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing" },
      ),
    );
    expect(ignored.status).toBe(200);
  });

  it("order status: the refused state", () => {
    setState("store-order-status", "refused");
    const refused = answer(
      call(
        "PUT",
        `admin/commerce/orders/${d1}/status`,
        {},
        { status: "processing" },
      ),
    );
    expect(refused.status).toBe(403);
    expect((refused.body as Body).message).toBe(FORBIDDEN);
  });

  it("products: the order, the shop and search filters, and the limit", () => {
    const ids = (query: Record<string, string>) =>
      (answer(call("GET", "admin/catalog/products", query)).body as Body[]).map(
        (row) => row._id,
      );
    expect(ids({})).toEqual([e1, e3, e2]);
    expect(ids({ shop_slug: "GadgetHub" })).toEqual([e1, e3]);
    expect(ids({ search: "CASE" })).toEqual([e3]);
    expect(ids({ limit: "2" })).toHaveLength(2);
    const badLimits = [
      ["500", "limit must not be greater than 100"],
      ["0", "limit must not be less than 1"],
      ["1.5", "limit must be an integer number"],
    ] as const;
    for (const [limit, message] of badLimits) {
      const bad = answer(call("GET", "admin/catalog/products", { limit }));
      expect(bad.status, limit).toBe(400);
      expect((bad.body as Body).message, limit).toBe(message);
    }
  });

  it("products: the empty, error and refused states", () => {
    setState("store-products", "empty");
    expect(answer(call("GET", "admin/catalog/products")).body).toEqual([]);
    setState("store-products", "error");
    expect(answer(call("GET", "admin/catalog/products")).status).toBe(500);
    setState("store-products", "refused");
    expect(answer(call("GET", "admin/catalog/products")).status).toBe(403);
  });

  it("stock save: two saves from one read, the first wins and the second gets the conflict", () => {
    const expected = "2026-10-28T09:30:00.000Z";
    const first = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 40, expected_updated_at: expected },
      ),
    );
    expect(first.status).toBe(200);
    const saved = first.body as Body;
    expect(saved.inventory_quantity).toBe(40);
    expect(Date.parse(saved.updatedAt as string)).toBeGreaterThan(
      Date.parse(expected),
    );
    expect(saved.updated_by).toBe("mock-admin@gogocash.co");
    const second = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 38, expected_updated_at: expected },
      ),
    );
    expect(second.status).toBe(409);
    const conflict = second.body as Body;
    expect(conflict.code).toBe("CATALOG_PRODUCT_CHANGED");
    expect(conflict.message).toBe(ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE);
    expect(conflict.current_stock).toEqual({
      inventory_quantity: 40,
      variants: { "GH-EAR-001": 42 },
      updated_at: saved.updatedAt,
    });
    const rows = answer(call("GET", "admin/catalog/products")).body as Body[];
    expect(rows.find((row) => row._id === e1)!.inventory_quantity).toBe(40);
  });

  it("NEW (#4369 D1) stock save: without expected_updated_at there is no check; variants keep held stock and unsent fields", () => {
    const plain = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 41 },
      ),
    );
    expect(plain.status).toBe(200);
    expect((plain.body as Body).inventory_quantity).toBe(41);
    const replaced = answer(
      call(
        "PUT",
        `admin/catalog/products/${e3}`,
        {},
        {
          variants: [
            {
              sku: "GH-CASE-RED",
              price_amount: 25000,
              currency: "THB",
              inventory_quantity: 7,
            },
            {
              sku: "GH-CASE-BLU",
              price_amount: 25000,
              currency: "THB",
              inventory_quantity: 4,
            },
          ],
        },
      ),
    );
    expect(replaced.status).toBe(200);
    const variants = (replaced.body as Body).variants as Body[];
    expect(variants.map((variant) => variant.inventory_quantity)).toEqual([
      7, 4,
    ]);
    expect(
      variants.find((variant) => variant.sku === "GH-CASE-BLU"),
    ).toMatchObject({
      reserved_quantity: 1,
      title: "Blue",
    });
  });

  it("a save that drops GH-CASE-BLU (reserved 1) answers 409 and changes nothing", () => {
    const before = answer(call("GET", "admin/catalog/products")).body;
    const dropped = answer(
      call(
        "PUT",
        `admin/catalog/products/${e3}`,
        {},
        {
          inventory_quantity: 9,
          variants: [
            {
              sku: "GH-CASE-RED",
              price_amount: 25000,
              currency: "THB",
              inventory_quantity: 7,
            },
          ],
        },
      ),
    );
    expect(dropped.status).toBe(409);
    expect((dropped.body as Body).message).toBe(
      ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
    );
    expect((dropped.body as Body).code).toBeUndefined();
    expect(answer(call("GET", "admin/catalog/products")).body).toEqual(before);
  });

  it("stock save: the stock numbers, the SKUs, the precondition and the id are checked", () => {
    const refusal = (path: string, body: unknown) => {
      const result = answer(call("PUT", path, {}, body));
      expect(result.status).toBe(400);
      return (result.body as Body).message;
    };
    const product = `admin/catalog/products/${e1}`;
    expect(refusal(product, { inventory_quantity: -1 })).toBe(
      "inventory_quantity must not be less than 0",
    );
    expect(refusal(product, { inventory_quantity: 1.5 })).toBe(
      "inventory_quantity must be an integer number",
    );
    expect(
      refusal(`admin/catalog/products/${e3}`, {
        variants: [{ sku: "GH-CASE-RED", inventory_quantity: -1 }],
      }),
    ).toBe("variants.0.inventory_quantity must not be less than 0");
    expect(refusal(product, { expected_updated_at: "yesterday" })).toBe(
      "expected_updated_at must be a valid ISO 8601 date string",
    );
    expect(
      refusal("admin/catalog/products/cp_sku1", { inventory_quantity: 3 }),
    ).toBe("The id you provided is not valid.");
    const missing = answer(
      call(
        "PUT",
        "admin/catalog/products/665f0c0ffee00000000000ff",
        {},
        { inventory_quantity: 3 },
      ),
    );
    expect(missing.status).toBe(404);
    expect((missing.body as Body).message).toBe("Product not found");
  });

  it("stock save: only approver and up with catalog:manage may save", () => {
    for (const role of ["editor", "accountant"]) {
      const refused = answer(
        call(
          "PUT",
          `admin/catalog/products/${e1}`,
          {},
          { inventory_quantity: 5 },
          role,
        ),
      );
      expect(refused.status, role).toBe(403);
      expect((refused.body as Body).message, role).toBe(FORBIDDEN);
    }
    const allowed = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 5 },
        "admin",
      ),
    );
    expect(allowed.status).toBe(200);
  });

  it("stock save: the error state changes nothing; empty is ignored", () => {
    setState("store-product-save", "error");
    const failed = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 5 },
      ),
    );
    expect(failed.status).toBe(500);
    const rows = answer(call("GET", "admin/catalog/products")).body as Body[];
    expect(rows.find((row) => row._id === e1)!.inventory_quantity).toBe(42);
    setState("store-product-save", "empty");
    const ignored = answer(
      call(
        "PUT",
        `admin/catalog/products/${e1}`,
        {},
        { inventory_quantity: 5 },
      ),
    );
    expect(ignored.status).toBe(200);
  });

  it("shop name check: the stored form, taken, free for its own shop, and empty", () => {
    const check = (query: Record<string, string>) =>
      answer(call("GET", "admin/catalog/shops/slug-check", query)).body;
    expect(check({ slug: "GadgetHub" })).toEqual({
      slug: "gadgethub",
      available: false,
      reason: "taken",
    });
    expect(check({ slug: "GadgetHub", brand_id: "cs1" })).toEqual({
      slug: "gadgethub",
      available: true,
      reason: null,
    });
    expect(check({ slug: "  New Shop!! " })).toEqual({
      slug: "new-shop",
      available: true,
      reason: null,
    });
    expect(check({ slug: "!!!" })).toEqual({
      slug: "",
      available: false,
      reason: "empty",
    });
  });

  it("shop name check: a missing or over-long name is refused", () => {
    const refusal = (query: Record<string, string>) =>
      answer(call("GET", "admin/catalog/shops/slug-check", query));
    const none = refusal({});
    expect(none.status).toBe(400);
    expect((none.body as Body).message).toBe(
      "slug must be shorter than or equal to 120 characters, slug must be a string",
    );
    const long = refusal({ slug: "a".repeat(121) });
    expect(long.status).toBe(400);
    expect((long.body as Body).message).toBe(
      "slug must be shorter than or equal to 120 characters",
    );
  });

  it("shop name check: the empty, error and refused states", () => {
    setState("shop-slug-check", "empty");
    expect(
      answer(
        call("GET", "admin/catalog/shops/slug-check", { slug: "gadgethub" }),
      ).body,
    ).toEqual({ slug: "gadgethub", available: true, reason: null });
    setState("shop-slug-check", "error");
    expect(
      answer(
        call("GET", "admin/catalog/shops/slug-check", { slug: "gadgethub" }),
      ).status,
    ).toBe(500);
    setState("shop-slug-check", "refused");
    expect(
      answer(
        call("GET", "admin/catalog/shops/slug-check", { slug: "gadgethub" }),
      ).status,
    ).toBe(403);
  });

  it("legal library: the two seeded documents, with no market, and their revisions", () => {
    const library = answer(call("GET", "admin/legal-documents")).body as {
      documents: Body[];
      revisions: Body[];
    };
    expect(library.documents.map((doc) => doc.slug)).toEqual([
      "privacy-notice",
      "terms-of-service",
    ]);
    for (const doc of library.documents) {
      expect(doc).toMatchObject({
        market: null,
        id: `legal-document-${String(doc.slug)}`,
        archivedAt: null,
      });
    }
    const terms = library.revisions.find(
      (revision) => revision.slug === "terms-of-service",
    )!;
    expect(terms).toMatchObject({
      effectiveAt: expect.any(String),
      status: "draft",
      updatedBy: "mock-admin@gogocash.co",
    });
    expect((terms.navigation as Body).labelTh).toBe("ข้อกำหนดการให้บริการ");
  });

  it("legal library: a country's own version is listed with its market", () => {
    const posted = tryMockLegalDocumentsRequest({
      method: "POST",
      path: ["admin", "legal-documents"],
      body: {
        slug: "privacy-notice-vn",
        type: "privacy_notice",
        title: "Privacy Notice VN",
        version: "1.0",
        effectiveAt: "2026-11-01T00:00:00.000Z",
        markdown: "# Privacy",
        navigation: {
          profile: true,
          footer: true,
          labelEn: "Privacy",
          labelTh: "ความเป็นส่วนตัว",
          order: 11,
        },
      },
    });
    expect(posted?.status).toBe(200);
    const library = answer(call("GET", "admin/legal-documents")).body as {
      documents: Body[];
    };
    expect(library.documents).toHaveLength(3);
    expect(
      library.documents.find((doc) => doc.slug === "privacy-notice-vn"),
    ).toMatchObject({
      market: "VN",
    });
  });

  it("legal library: support and up; a viewer, an accountant and a custom role are refused", () => {
    expect(
      answer(call("GET", "admin/legal-documents", {}, undefined, "editor"))
        .status,
    ).toBe(200);
    for (const role of ["viewer", "accountant"]) {
      const refused = answer(
        call("GET", "admin/legal-documents", {}, undefined, role),
      );
      expect(refused.status, role).toBe(403);
      expect((refused.body as Body).message, role).toBe(FORBIDDEN);
    }
    createRole({ label: "Legal reader", permissions: ["legal:view"] });
    expect(
      answer(
        call("GET", "admin/legal-documents", {}, undefined, "legal_reader"),
      ).status,
    ).toBe(403);
  });

  it("legal library: the empty, error and refused states", () => {
    setState("legal-documents", "empty");
    expect(answer(call("GET", "admin/legal-documents")).body).toEqual({
      documents: [],
      revisions: [],
    });
    setState("legal-documents", "error");
    expect(answer(call("GET", "admin/legal-documents")).status).toBe(500);
    setState("legal-documents", "refused");
    expect(answer(call("GET", "admin/legal-documents")).status).toBe(403);
  });

  it("roles: the five built-in roles, in order, with their admin counts", () => {
    const data = (answer(call("GET", "admin/roles")).body as { data: Body[] })
      .data;
    expect(data.map((role) => role.id)).toEqual([
      "super_admin",
      "admin",
      "accountant",
      "editor",
      "viewer",
    ]);
    expect(data.map((role) => role.adminCount)).toEqual([1, 1, 0, 1, 1]);
    for (const role of data) expect(typeof role.description).toBe("string");
  });

  it("custom role permissions: 36 view and manage actions, none of the admin-only or Super Admin ones (D6 a)", () => {
    expect(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS).toHaveLength(36);
    expect(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS).toContain("inbox:manage");
    expect(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS).toContain("withdraw:manage");
    for (const permission of [
      "withdraw:approve",
      "payments:refund",
      "partner:credentials",
      "legal:publish",
      "notification:approve",
      "adminUsers:manage",
      "fee:manage",
      "brands:manage",
      "sponsor:manage",
    ]) {
      expect(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS, permission).not.toContain(
        permission,
      );
    }
  });

  it("roles: the empty, error and refused states", () => {
    setState("roles", "empty");
    const data = (answer(call("GET", "admin/roles")).body as { data: Body[] })
      .data;
    expect(data.map((role) => role.id)).toEqual([
      "super_admin",
      "admin",
      "accountant",
      "editor",
      "viewer",
    ]);
    expect(data.every((role) => role.adminCount === 0)).toBe(true);
    setState("roles", "error");
    expect(answer(call("GET", "admin/roles")).status).toBe(500);
    setState("roles", "refused");
    expect(answer(call("GET", "admin/roles")).status).toBe(403);
  });

  it("role-create: a valid body answers 201, and the role is listed last with no admins", () => {
    const created = answer(
      call(
        "POST",
        "admin/roles",
        {},
        {
          label: "Support lead",
          description: "Answers members",
          permissions: ["inbox:view", "inbox:manage"],
        },
      ),
    );
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: "support_lead",
      label: "Support lead",
      description: "Answers members",
      system: false,
      permissions: ["inbox:view", "inbox:manage"],
      adminCount: 0,
    });
    const data = (answer(call("GET", "admin/roles")).body as { data: Body[] })
      .data;
    expect(data).toHaveLength(6);
    expect(data[5]!.id).toBe("support_lead");
  });

  it("role-create: the permissions, the label and the description are checked", () => {
    const refusal = (body: Record<string, unknown>) => {
      const result = answer(call("POST", "admin/roles", {}, body));
      expect(result.status).toBe(400);
      return (result.body as Body).message;
    };
    expect(refusal({ label: "Lead", permissions: ["withdraw:approve"] })).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );
    expect(refusal({ label: "Lead", permissions: ["adminUsers:manage"] })).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );
    expect(refusal({ label: "Lead", permissions: [] })).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );
    expect(refusal({ label: "", permissions: ["inbox:view"] })).toBe(
      ADMIN_V2_ROLE_LABEL_MESSAGE,
    );
    expect(
      refusal({ label: "x".repeat(61), permissions: ["inbox:view"] }),
    ).toBe(ADMIN_V2_ROLE_LABEL_MESSAGE);
    expect(
      refusal({
        label: "Lead",
        description: "x".repeat(201),
        permissions: ["inbox:view"],
      }),
    ).toBe(ADMIN_V2_ROLE_DESCRIPTION_MESSAGE);
  });

  it("role-create: a name another role holds is refused, without case", () => {
    const taken = answer(
      call(
        "POST",
        "admin/roles",
        {},
        { label: "admin", permissions: ["inbox:view"] },
      ),
    );
    expect(taken.status).toBe(409);
    expect((taken.body as Body).message).toBe(ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE);
  });

  it("role-create: a label whose id the API reserves is refused, and no role is listed", () => {
    for (const label of ["Support", "Approver", "Superadmin"]) {
      const refused = answer(
        call("POST", "admin/roles", {}, { label, permissions: ["inbox:view"] }),
      );
      expect(refused.status, label).toBe(409);
      expect((refused.body as Body).message, label).toBe(
        ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
      );
    }
    const data = (answer(call("GET", "admin/roles")).body as { data: Body[] })
      .data;
    expect(data.map((role) => role.id)).toEqual([
      "super_admin",
      "admin",
      "accountant",
      "editor",
      "viewer",
    ]);
  });

  it("role-create: only a super admin, or a custom role holding adminUsers:manage, may write roles", () => {
    const body = { label: "Ops lead", permissions: ["inbox:view"] };
    const refused = answer(call("POST", "admin/roles", {}, body, "admin"));
    expect(refused.status).toBe(403);
    expect((refused.body as Body).message).toBe(FORBIDDEN);
    createRole({
      label: "Co Admin",
      permissions: ["adminUsers:view", "adminUsers:manage"],
    });
    expect(
      answer(call("POST", "admin/roles", {}, body, "co_admin")).status,
    ).toBe(201);
  });

  it("role-create: the error state answers 500; empty is ignored", () => {
    const body = { label: "Lead", permissions: ["inbox:view"] };
    setState("role-create", "error");
    expect(answer(call("POST", "admin/roles", {}, body)).status).toBe(500);
    setState("role-create", "empty");
    expect(answer(call("POST", "admin/roles", {}, body)).status).toBe(201);
  });

  it("role-update: a custom role changes; a built-in, an unknown id, a taken name and a bad permission are refused", () => {
    createRole({
      label: "Support lead",
      permissions: ["inbox:view", "inbox:manage"],
    });
    const updated = answer(
      call(
        "PUT",
        "admin/roles/support_lead",
        {},
        { permissions: ["inbox:view"] },
      ),
    );
    expect(updated.status).toBe(200);
    expect((updated.body as Body).permissions).toEqual(["inbox:view"]);
    const builtIn = answer(
      call("PUT", "admin/roles/editor", {}, { label: "Editors" }),
    );
    expect(builtIn.status).toBe(400);
    expect((builtIn.body as Body).message).toBe(ADMIN_V2_ROLE_BUILT_IN_MESSAGE);
    const unknown = answer(
      call("PUT", "admin/roles/nope", {}, { label: "Nope" }),
    );
    expect(unknown.status).toBe(404);
    expect((unknown.body as Body).message).toBe(
      ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
    );
    const taken = answer(
      call("PUT", "admin/roles/support_lead", {}, { label: "Viewer" }),
    );
    expect(taken.status).toBe(409);
    expect((taken.body as Body).message).toBe(ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE);
    const badPermission = answer(
      call(
        "PUT",
        "admin/roles/support_lead",
        {},
        { permissions: ["payments:refund"] },
      ),
    );
    expect(badPermission.status).toBe(400);
    expect((badPermission.body as Body).message).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );
  });

  it("role-update: only a super admin may write roles", () => {
    createRole({ label: "Support lead", permissions: ["inbox:view"] });
    const refused = answer(
      call("PUT", "admin/roles/support_lead", {}, { label: "Leads" }, "admin"),
    );
    expect(refused.status).toBe(403);
    expect((refused.body as Body).message).toBe(FORBIDDEN);
  });

  it("role-delete: a custom role is removed; a built-in role and an unknown id are refused", () => {
    createRole({ label: "Support lead", permissions: ["inbox:view"] });
    const removed = answer(call("DELETE", "admin/roles/support_lead"));
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true, id: "support_lead" });
    const ids = (
      answer(call("GET", "admin/roles")).body as { data: Body[] }
    ).data.map((role) => role.id);
    expect(ids).not.toContain("support_lead");
    const builtIn = answer(call("DELETE", "admin/roles/viewer"));
    expect(builtIn.status).toBe(400);
    expect((builtIn.body as Body).message).toBe(ADMIN_V2_ROLE_BUILT_IN_MESSAGE);
    const unknown = answer(call("DELETE", "admin/roles/nope"));
    expect(unknown.status).toBe(404);
    expect((unknown.body as Body).message).toBe(
      ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
    );
  });

  it("role-delete: a role an admin holds is refused, and nobody's access changes", () => {
    createRole({ label: "Night shift", permissions: ["inbox:view"] });
    mockAdminUsers[3]!.role = "night_shift";
    try {
      const held = answer(call("DELETE", "admin/roles/night_shift"));
      expect(held.status).toBe(409);
      expect((held.body as Body).message).toBe(ADMIN_V2_ROLE_IN_USE_MESSAGE);
      const data = (answer(call("GET", "admin/roles")).body as { data: Body[] })
        .data;
      expect(data.find((role) => role.id === "night_shift")?.adminCount).toBe(
        1,
      );
    } finally {
      mockAdminUsers[3]!.role = "viewer";
    }
  });

  it("email catalog: 15 messages, 5 always sent, English and Thai words", () => {
    const events = (
      answer(call("GET", "admin/emails/catalog")).body as {
        events: Body[];
      }
    ).events;
    expect(events).toHaveLength(15);
    expect(events[0]!.key).toBe("cashback.tracked");
    expect(events[14]).toMatchObject({
      key: "security.new_sign_in",
      always_send: true,
    });
    expect(events.filter((event) => event.always_send === true)).toHaveLength(
      5,
    );
    const paid = events.find((event) => event.key === "withdrawal.paid")!;
    const words = paid.words as Record<string, Body>;
    expect(words.th!.subject).toBe("เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว");
    expect(words.en!.locale).toBe("en");
    expect(words.th!.locale).toBe("th");
    expect((words.en!.push as Body).title).toBe(words.en!.subject);
  });

  it("email catalog: the empty, error and refused states", () => {
    setState("email-catalog", "empty");
    expect(answer(call("GET", "admin/emails/catalog")).body).toEqual({
      events: [],
    });
    setState("email-catalog", "error");
    expect(answer(call("GET", "admin/emails/catalog")).status).toBe(500);
    setState("email-catalog", "refused");
    expect(answer(call("GET", "admin/emails/catalog")).status).toBe(403);
  });

  it("reads: a custom role is refused the store and role reads; the message catalog needs notification:view", () => {
    createRole({
      label: "Store reader",
      permissions: ["orders:view", "catalog:view", "adminUsers:view"],
    });
    const reads: [string, Record<string, string>][] = [
      ["admin/commerce/orders", {}],
      ["admin/catalog/products", {}],
      ["admin/catalog/shops/slug-check", { slug: "gadgethub" }],
      ["admin/roles", {}],
    ];
    for (const [path, query] of reads) {
      const refused = answer(
        call("GET", path, query, undefined, "store_reader"),
      );
      expect(refused.status, path).toBe(403);
      expect((refused.body as Body).message, path).toBe(FORBIDDEN);
    }
    expect(
      answer(call("GET", "admin/emails/catalog", {}, undefined, "store_reader"))
        .status,
    ).toBe(403);
    createRole({ label: "Message reader", permissions: ["notification:view"] });
    expect(
      answer(
        call("GET", "admin/emails/catalog", {}, undefined, "message_reader"),
      ).status,
    ).toBe(200);
  });

  it("returns null for routes it does not own", () => {
    const others = [
      ["GET", "admin/catalog/shops"],
      ["GET", "admin/catalog/banners"],
      ["POST", "admin/legal-documents"],
      ["GET", "admin/roles/editor"],
      ["PATCH", "admin/roles/editor"],
      ["GET", "admin/emails/members"],
      ["GET", "admin/commerce/orders/x"],
    ] as const;
    for (const [method, path] of others) {
      expect(call(method, path), `${method} ${path}`).toBeNull();
    }
  });
});
