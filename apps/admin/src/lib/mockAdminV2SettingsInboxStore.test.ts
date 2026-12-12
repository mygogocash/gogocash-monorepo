import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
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
    expect(refusal(product, { expected_updated_at: null })).toBe(
      "expected_updated_at must be a valid ISO 8601 date string",
    );
    expect(refusal(product, { expected_updated_at: "2026-W44" })).toBe(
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

  it("product create (#4259): appends a draft and refuses without catalog:manage", () => {
    const created = answer(
      call(
        "POST",
        "admin/catalog/products",
        {},
        {
          title: "Desk lamp",
          slug: "desk-lamp",
          brand_id: "cs1",
          shop_slug: "gadgethub",
          default_sku: "GH-LAMP-001",
          price_amount: 89_000,
          currency: "THB",
          inventory_quantity: 5,
          variants: [
            {
              sku: "GH-LAMP-001",
              title: "White",
              price_amount: 89_000,
              currency: "THB",
              inventory_quantity: 5,
              active: true,
            },
          ],
          status: "draft",
        },
      ),
    );
    expect(created.status).toBe(201);
    const body = created.body as Body;
    expect(body.title).toBe("Desk lamp");
    expect(body.status).toBe("draft");
    expect(body.default_sku).toBe("GH-LAMP-001");
    const ids = (
      answer(call("GET", "admin/catalog/products")).body as Body[]
    ).map((row) => row._id);
    expect(ids[0]).toBe(body._id);
    const refused = answer(
      call(
        "POST",
        "admin/catalog/products",
        {},
        { title: "Nope", brand_id: "cs1" },
        "editor",
      ),
    );
    expect(refused.status).toBe(403);
  });

  it("product archive (#4259): DELETE marks archived", () => {
    const archived = answer(call("DELETE", `admin/catalog/products/${e2}`));
    expect(archived.status).toBe(200);
    expect((archived.body as Body).status).toBe("archived");
    const rows = answer(call("GET", "admin/catalog/products")).body as Body[];
    expect(rows.find((row) => row._id === e2)!.status).toBe("archived");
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

  it("email catalog: 18 messages, 6 always sent, English and Thai words", () => {
    const events = (
      answer(call("GET", "admin/emails/catalog")).body as {
        events: Body[];
      }
    ).events;
    expect(events).toHaveLength(18);
    expect(events[0]!.key).toBe("cashback.tracked");
    expect(events[16]).toMatchObject({
      key: "security.new_sign_in",
      always_send: true,
    });
    // #5726 slice 5.6: the welcome is last, an email only, and always sent.
    expect(events[17]).toMatchObject({
      key: "account.welcome",
      category: "welcome",
      channels: ["email"],
      always_send: true,
    });
    expect(events.filter((event) => event.always_send === true)).toHaveLength(
      6,
    );
    const paid = events.find((event) => event.key === "withdrawal.paid")!;
    const words = paid.words as Record<string, Body>;
    expect(words.th!.subject).toBe("เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว");
    expect(words.en!.locale).toBe("en");
    expect(words.th!.locale).toBe("th");
    expect((words.en!.push as Body).title).toBe(words.en!.subject);
  });

  it("email catalog (#5723): Vietnamese words, only cashback.confirmed unsent, nine system emails and the ops count", () => {
    const body = answer(call("GET", "admin/emails/catalog")).body as {
      events: Body[];
      system_emails: Body[];
      ops_alert_count: number;
    };
    const paid = body.events.find((event) => event.key === "withdrawal.paid")!;
    expect((paid.words as Record<string, Body>).vi).toMatchObject({
      locale: "vi",
      subject: "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn",
    });
    expect(
      body.events
        .filter((event) => event.sent_by_code !== true)
        .map((event) => event.key),
    ).toEqual(["cashback.confirmed"]);
    expect(body.system_emails.map((email) => email.key)).toEqual([
      "otp.email_verification",
      "otp.mycashback_claim",
      "otp.contact_change",
      "otp.mycashback_link",
      "campaign.email",
      "pdpa.data_export",
      "beta.invite",
      "admin.invite",
      "admin.password_reset",
      "admin.problem_report",
    ]);
    expect(body.ops_alert_count).toBe(45);
  });

  it("email catalog: the empty, error and refused states", () => {
    setState("email-catalog", "empty");
    expect(answer(call("GET", "admin/emails/catalog")).body).toEqual({
      events: [],
      system_emails: [],
      ops_alert_count: 45,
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

describe("Admin v2 Phase 6 mock: the Customer inbox (#4380, #4273)", () => {
  type Row = Body & { id: string };
  type Page = { items: Row[]; next_cursor: string | null };
  type View = {
    thread: Row;
    messages: Row[];
    snapshot: Body;
    next_before: string | null;
  };

  const INBOX = "admin/customer-inbox";
  const PAGED = { paged: "1" };
  const IN_APP = "66f6a1b2c3d4e5f6a7b8c9d0";
  const LINE = "507f1f77bcf86cd7994390aa";
  const MESSENGER = "66f6a1b2c3d4e5f6a7b8c9d2";
  const SELF_SERVE = "66f6a1b2c3d4e5f6a7b8c9d4";
  const LATE = "66f6a1b2c3d4e5f6a7b8c9d6";
  const UNKNOWN = "66f6a1b2c3d4e5f6a7b8c9ff";
  const PLOY = "66f6a1b2c3d4e5f6a7b8c9d1";
  const KRIT = "66f6a1b2c3d4e5f6a7b8c9d3";
  const RECEIPT_ID = "66f6a1b2c3d4e5f6a7b8ca99";

  const page = (query: Record<string, string> = {}) =>
    answer(call("GET", INBOX, { ...PAGED, ...query })).body as Page;
  const ids = (query: Record<string, string> = {}) =>
    page(query).items.map((row) => row.id);
  const rowOf = (id: string) => page().items.find((row) => row.id === id)!;
  const thread = (id: string, query: Record<string, string> = {}) =>
    answer(call("GET", `${INBOX}/${id}`, { ...PAGED, ...query })).body as View;
  const expectRefusal = (result: Answer, status: number, text: string) => {
    const refused = answer(result);
    expect(refused.status, text).toBe(status);
    expect((refused.body as Body).message).toBe(text);
  };

  beforeEach(() => {
    __resetMockAdminV2SettingsInboxStoreForTest();
    __resetRolesForTest();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("I1 list: newest first, with names, last messages, topics and unread", () => {
    const rows = page().items;
    expect(rows.map((row) => row.id)).toEqual([
      IN_APP,
      SELF_SERVE,
      MESSENGER,
      LATE,
      LINE,
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(IN_APP)).toMatchObject({
      memberName: { displayName: "ploy.s", source: "username" },
      topic: "missing_cashback",
      unread: true,
      following: false,
      alertsMuted: false,
      block: null,
      lastMessage: {
        direction: "outbound",
        kind: "auto_reply",
        hasPhotos: false,
        at: "2026-09-27T03:10:05.000Z",
      },
    });
    expect(byId.get(MESSENGER)).toMatchObject({
      memberName: { displayName: "krit.w", source: "username" },
      topic: null,
      unread: false,
      lastMessage: { kind: "text", preview: "Open Wallet, then Withdraw." },
    });
    expect(byId.get(SELF_SERVE)).toMatchObject({
      memberName: { displayName: null, source: null },
      topic: "coupon",
      unread: true,
      lastMessage: {
        direction: "inbound",
        kind: "text",
        preview: "",
        hasPhotos: true,
        at: "2026-09-26T11:00:02.000Z",
      },
      lastMessageAt: "2026-09-26T11:00:02.000Z",
    });
    expect(byId.get(LINE)).toMatchObject({
      memberName: { displayName: null, source: null },
      linked: false,
      unread: true,
      memberLastReadAt: null,
      closedAt: null,
      resolvedVia: null,
      csat: null,
      supportBlockedUntil: null,
      lastMessage: {
        direction: "inbound",
        kind: "text",
        preview: expect.stringContaining("Shop Now"),
      },
    });
  });

  it("I2 list: the classic offset pages, the filters, and the limit and cursor checks", () => {
    expect(ids({ limit: "2" })).toEqual([IN_APP, SELF_SERVE]);
    expect(page({ limit: "2" }).next_cursor).toBe("o2");
    expect(ids({ limit: "2", cursor: "o2" })).toEqual([MESSENGER, LATE]);
    expect(page({ limit: "2", cursor: "o2" }).next_cursor).toBe("o4");
    expect(page({ limit: "2", cursor: "o4" })).toMatchObject({
      items: [{ id: LINE }],
      next_cursor: null,
    });
    expect(ids({ channel: "messenger" })).toEqual([MESSENGER, LATE]);
    expect(ids({ unanswered: "1" })).toEqual([IN_APP, LATE, LINE]);
    const badLimit = answer(call("GET", INBOX, { ...PAGED, limit: "51" }));
    expect(badLimit.status).toBe(400);
    expect(badLimit.body).toMatchObject({
      statusCode: 400,
      code: "INVALID_LIMIT",
      message: "limit must be an integer from 1 to 50.",
      path: "/admin/customer-inbox?paged=[redacted]&limit=[redacted]",
    });
    expect(
      answer(call("GET", INBOX, { ...PAGED, cursor: "x" })).body,
    ).toMatchObject({ statusCode: 400, code: "INVALID_CURSOR" });
  });

  it("I3 search: name, User ID, LINE or Messenger ID and the last message, without case, before paging", () => {
    const found = (search: string, query: Record<string, string> = {}) =>
      ids({ ...query, search });
    expect(found("PLOY")).toEqual([IN_APP]);
    expect(found(KRIT)).toEqual([MESSENGER]);
    expect(found("umockline")).toEqual([LINE]);
    expect(found("psid-1001")).toEqual([MESSENGER]);
    expect(found("mock-psid")).toEqual([MESSENGER, LATE]);
    expect(found("wallet")).toEqual([MESSENGER]);
    // "Missing cashback" is the in-app chat's first message, not its last.
    expect(found("cashback")).toEqual([LATE]);
    expect(found("  krit  ", { limit: "1" })).toEqual([MESSENGER]);
    expect(page({ search: "krit", limit: "1" }).next_cursor).toBeNull();
  });

  it("I4 search: 1 to 100 characters after trimming, with no NUL byte", () => {
    // A NUL byte answers 400 as the API's query pipe does (#4273 slice 3,
    // review round 1, L7), not a 500 from the database.
    for (const search of ["", "   ", "x".repeat(101), "ab\u0000cd"]) {
      expectRefusal(
        call("GET", INBOX, { ...PAGED, search }),
        400,
        ADMIN_V2_INBOX_SEARCH_MESSAGE,
      );
    }
    expect(
      answer(call("GET", INBOX, { ...PAGED, search: "x".repeat(100) })).status,
    ).toBe(200);
  });

  it("I5 thread: today's fields, photos on each message, and the receipt in time order", () => {
    const view = thread(IN_APP);
    expect(view.thread).toMatchObject({
      id: IN_APP,
      channel: "in_app",
      unread: true,
      memberName: { displayName: "ploy.s", source: "username" },
    });
    expect(view.messages.map((row) => row.id)).toEqual([
      "66f6a1b2c3d4e5f6a7b8ca01",
      "66f6a1b2c3d4e5f6a7b8ca02",
      RECEIPT_ID,
      "66f6a1b2c3d4e5f6a7b8ca03",
      "66f6a1b2c3d4e5f6a7b8ca04",
    ]);
    expect(view.messages[2]).toEqual({
      id: RECEIPT_ID,
      direction: "inbound",
      body: "",
      createdAt: "2026-09-27T03:09:00.000Z",
      sentByAdminId: null,
      kind: "text",
      systemCode: null,
      systemVars: null,
      topic: null,
      context: null,
      outcome: null,
      attachmentIds: ["att_receipt_1"],
      senderDisplayName: null,
      deliveryKind: null,
      deliveryState: "sent",
      attachments: [
        {
          id: "att_receipt_1",
          width: 1080,
          height: 1920,
          contentType: "image/jpeg",
        },
      ],
    });
    expect(view.messages[0]).toMatchObject({
      kind: "topic",
      topic: "missing_cashback",
      attachments: [],
    });
    expect(view.messages[1]!.context).toEqual({
      type: "missing_order",
      refId: "66f6a1b2c3d4e5f6a7b8cb01",
      snapshot: {
        shop_name: "Mock Shop TH",
        source_status: "pending",
        amount_minor: 14900,
        currency: "THB",
        occurred_at: "2026-09-20T00:00:00.000Z",
      },
    });
    expect(view.snapshot).toEqual({
      linked: true,
      country: "TH",
      lastConversion: null,
      openMissingOrders: 1,
    });
    expect(view.next_before).toBeNull();
  });

  it("I6 thread: pages from the newest end, the classic checks, and an unknown chat", () => {
    const newest = thread(IN_APP, { limit: "2" });
    expect(newest.messages.map((row) => row.id)).toEqual([
      "66f6a1b2c3d4e5f6a7b8ca03",
      "66f6a1b2c3d4e5f6a7b8ca04",
    ]);
    expect(newest.next_before).toBe("o2");
    const older = thread(IN_APP, { limit: "2", before: "o2" });
    expect(older.messages.map((row) => row.id)).toEqual([
      "66f6a1b2c3d4e5f6a7b8ca02",
      RECEIPT_ID,
    ]);
    expect(older.next_before).toBe("o4");
    expectRefusal(
      call("GET", `${INBOX}/${UNKNOWN}`, PAGED),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
    expect(
      answer(call("GET", `${INBOX}/${IN_APP}`, { ...PAGED, before: "x" })).body,
    ).toMatchObject({ statusCode: 400, code: "INVALID_CURSOR" });
  });

  it("I7 unread: a chat no admin opened, then read, Mark as unread, read again", () => {
    expect(rowOf(IN_APP).unread).toBe(true);
    expect(answer(call("POST", `${INBOX}/${IN_APP}/read`))).toEqual({
      status: 204,
      body: null,
    });
    expect(rowOf(IN_APP).unread).toBe(false);
    expect(answer(call("POST", `${INBOX}/${IN_APP}/unread`))).toEqual({
      status: 200,
      body: { ok: true, unread: true },
    });
    expect(rowOf(IN_APP).unread).toBe(true);
    expect(answer(call("POST", `${INBOX}/${IN_APP}/read`)).status).toBe(204);
    expect(rowOf(IN_APP).unread).toBe(false);
    expectRefusal(
      call("POST", `${INBOX}/${UNKNOWN}/read`),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
  });

  it("I8 following and alerts: shared flags, booleans only, and an unknown chat", () => {
    expect(
      answer(
        call("POST", `${INBOX}/${LINE}/following`, {}, { following: true }),
      ),
    ).toEqual({ status: 200, body: { ok: true, following: true } });
    expect(
      answer(call("POST", `${INBOX}/${LINE}/alerts`, {}, { muted: true })),
    ).toEqual({ status: 200, body: { ok: true, alertsMuted: true } });
    expect(rowOf(LINE)).toMatchObject({
      following: true,
      alertsMuted: true,
      status: "open",
      unread: true,
    });
    expect(ids({ unanswered: "1" })).toContain(LINE);
    expect(rowOf(IN_APP)).toMatchObject({
      following: false,
      alertsMuted: false,
    });
    expectRefusal(
      call("POST", `${INBOX}/${LINE}/following`, {}, { following: "yes" }),
      400,
      "following must be a boolean value",
    );
    expectRefusal(
      call("POST", `${INBOX}/${LINE}/alerts`, {}, {}),
      400,
      "muted must be a boolean value",
    );
    expectRefusal(
      call("POST", `${INBOX}/${UNKNOWN}/following`, {}, { following: true }),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
    expectRefusal(
      call("POST", `${INBOX}/${UNKNOWN}/unread`),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
    for (const [method, action, body] of [
      ["POST", "alerts", { muted: true }],
      ["POST", "block", { reason: "x" }],
      ["DELETE", "block", undefined],
    ] as const) {
      expectRefusal(
        call(method, `${INBOX}/${UNKNOWN}/${action}`, {}, body),
        404,
        ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
      );
    }
    expect(
      answer(
        call("POST", `${INBOX}/${LINE}/following`, {}, { following: false }),
      ).body,
    ).toEqual({ ok: true, following: false });
    expect(rowOf(LINE).following).toBe(false);
  });

  it("I9 block: in-app only, a reason of 1 to 500 characters; unblock lifts it", () => {
    const blocked = answer(
      call(
        "POST",
        `${INBOX}/${IN_APP}/block`,
        {},
        { reason: "  Abusive messages  " },
      ),
    );
    expect(blocked.status).toBe(200);
    const block = (blocked.body as { block: Body }).block;
    expect(block).toMatchObject({
      reason: "Abusive messages",
      byLabel: "mock-admin@gogocash.co",
    });
    expect(typeof block.at).toBe("string");
    expect(rowOf(IN_APP).block).toEqual(block);
    for (const id of [LINE, MESSENGER]) {
      const refused = answer(
        call("POST", `${INBOX}/${id}/block`, {}, { reason: "Spam" }),
      );
      expect(refused.status, id).toBe(409);
      expect(refused.body).toMatchObject({
        statusCode: 409,
        code: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
        message: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
      });
      expect(rowOf(id).block).toBeNull();
    }
    for (const reason of ["", "   ", "x".repeat(501), 5]) {
      expectRefusal(
        call("POST", `${INBOX}/${SELF_SERVE}/block`, {}, { reason }),
        400,
        ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
      );
    }
    expect(
      answer(
        call(
          "POST",
          `${INBOX}/${SELF_SERVE}/block`,
          {},
          { reason: "x".repeat(500) },
        ),
      ).status,
    ).toBe(200);
    expect(answer(call("DELETE", `${INBOX}/${IN_APP}/block`))).toEqual({
      status: 200,
      body: { ok: true, block: null },
    });
    expect(rowOf(IN_APP).block).toBeNull();
    expect(answer(call("DELETE", `${INBOX}/${LINE}/block`)).status).toBe(409);
  });

  it("I10 send: through the classic store, 201 with the provider id and the channel", () => {
    const KEY = "3f6c2a1e-5b7d-4c8e-9a0b-1c2d3e4f5a6b";
    // A key that is not a UUID v4 is refused before the chat is looked up, as the API's pipe does.
    const notV4 = [
      [LINE, "r1"],
      [LINE, "3f6c2a1e-5b7d-1c8e-9a0b-1c2d3e4f5a6b"],
      // The variant nibble must be 8, 9, a or b, as the API's @IsUUID('4').
      [LINE, "3f6c2a1e-5b7d-4c8e-ca0b-1c2d3e4f5a6b"],
      // The whole value must be the UUID: no leading space.
      [LINE, " 3f6c2a1e-5b7d-4c8e-9a0b-1c2d3e4f5a6b"],
      [UNKNOWN, "r1"],
    ];
    for (const [id, key] of notV4) {
      expectRefusal(
        call(
          "POST",
          `${INBOX}/${id}/send`,
          {},
          { body: "Hi", client_request_id: key },
        ),
        400,
        "client_request_id must be a UUID",
      );
    }
    expect(thread(LINE).messages).toHaveLength(1);
    const sent = answer(
      call(
        "POST",
        `${INBOX}/${LINE}/send`,
        {},
        { body: "We are checking.", client_request_id: KEY },
      ),
    );
    expect(sent).toEqual({
      status: 201,
      body: {
        ok: true,
        providerMessageId: `out:${LINE}:${KEY}`,
        messageId: "mock-out-1",
        deliveryState: "sent",
        duplicate: false,
      },
    });
    expect(
      answer(
        call(
          "POST",
          `${INBOX}/${LINE}/send`,
          {},
          { body: "We are checking.", client_request_id: KEY },
        ),
      ).body,
    ).toMatchObject({
      messageId: "mock-out-1",
      duplicate: true,
      providerMessageId: `out:${LINE}:${KEY}`,
    });
    expect(thread(LINE).messages.at(-1)).toMatchObject({
      id: "mock-out-1",
      direction: "outbound",
      body: "We are checking.",
      deliveryKind: "line_push",
      sentByAdminId: "mock-admin",
    });
    expect(rowOf(LINE)).toMatchObject({
      status: "waiting_customer",
      lastMessage: { direction: "outbound", preview: "We are checking." },
    });
    const reused = answer(
      call(
        "POST",
        `${INBOX}/${LINE}/send`,
        {},
        { body: "Other words.", client_request_id: KEY },
      ),
    );
    expect(reused.status).toBe(409);
    expect(reused.body).toMatchObject({
      statusCode: 409,
      code: "IDEMPOTENCY_KEY_REUSED",
      path: `/admin/customer-inbox/${LINE}/send`,
    });
    expectRefusal(
      call("POST", `${INBOX}/${LINE}/send`, {}, { body: "   " }),
      400,
      "Reply body is required.",
    );
    const long = answer(
      call(
        "POST",
        `${INBOX}/${SELF_SERVE}/send`,
        {},
        { body: "a".repeat(130) },
      ),
    );
    expect(long.body).toMatchObject({
      providerMessageId: `out:${SELF_SERVE}:mock-out-2`,
    });
    expect(long.body).not.toHaveProperty("deliveredVia");
    expect(rowOf(SELF_SERVE).lastMessage).toMatchObject({
      preview: "a".repeat(120),
    });
    // Upper case is a UUID v4 too: the API's check ignores case.
    expect(
      answer(
        call(
          "POST",
          `${INBOX}/${IN_APP}/send`,
          {},
          {
            body: "Hi",
            client_request_id: "9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D",
          },
        ),
      ).status,
    ).toBe(201);
    __resetMockAdminV2SettingsInboxStoreForTest();
    expect(thread(LINE).messages).toHaveLength(1);
  });

  it("I11 send (D10, #4273 call 2B): a linked Messenger chat past its window goes to the in-app chat and is recorded on the Messenger chat, which leaves Waiting; an unlinked one is refused", () => {
    const KEY = "3f6c2a1e-5b7d-4c8e-9a0b-1c2d3e4f5a6b";
    const before = thread(MESSENGER).messages.length;
    const late = answer(
      call(
        "POST",
        `${INBOX}/${MESSENGER}/send`,
        {},
        { body: "Open Wallet, then Withdraw.", client_request_id: KEY },
      ),
    );
    expect(late).toEqual({
      status: 201,
      body: {
        ok: true,
        providerMessageId: `out:${MESSENGER}:${KEY}`,
        messageId: expect.stringMatching(/^mock-out-/),
        deliveryState: "sent",
        duplicate: false,
        deliveredVia: "in_app",
      },
    });
    expect(thread(MESSENGER).messages).toHaveLength(before + 1);
    expect(thread(MESSENGER).messages.at(-1)).toMatchObject({
      direction: "outbound",
      body: "Open Wallet, then Withdraw.",
      deliveryKind: "in_app",
    });
    expect(rowOf(MESSENGER).status).toBe("waiting_customer");
    const retry = answer(
      call(
        "POST",
        `${INBOX}/${MESSENGER}/send`,
        {},
        { body: "Open Wallet, then Withdraw.", client_request_id: KEY },
      ),
    );
    expect(retry.body).toMatchObject({ duplicate: true });
    expect(thread(MESSENGER).messages).toHaveLength(before + 1);
    // Only the window's 403 takes the D10 route; an empty reply is refused as today.
    expectRefusal(
      call("POST", `${INBOX}/${MESSENGER}/send`, {}, { body: "   " }),
      400,
      "Reply body is required.",
    );
    expect(
      answer(
        call("POST", `${INBOX}/${LATE}/send`, {}, { body: "Checking now." }),
      ),
    ).toEqual({
      status: 403,
      body: {
        statusCode: 403,
        message: "Messenger 24-hour window has closed.",
        timestamp: expect.any(String),
        path: `/admin/customer-inbox/${LATE}/send`,
      },
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-20T09:00:00.000Z"));
    const inWindow = answer(
      call("POST", `${INBOX}/${MESSENGER}/send`, {}, { body: "Hello again." }),
    );
    expect(inWindow.status).toBe(201);
    expect(inWindow.body).toMatchObject({
      messageId: expect.stringMatching(/^mock-out-/),
      duplicate: false,
    });
    expect(inWindow.body).not.toHaveProperty("deliveredVia");
  });

  it("I12 photo: a 300 s link for a photo in that chat; anything else 404", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T05:00:00.000Z"));
    expect(
      answer(call("GET", `${INBOX}/${IN_APP}/attachments/att_receipt_1`)),
    ).toEqual({
      status: 200,
      body: {
        url: "/images/merchant-logos/gadgethub-th.png",
        expiresAt: "2026-10-30T05:05:00.000Z",
      },
    });
    expectRefusal(
      call("GET", `${INBOX}/${LINE}/attachments/att_receipt_1`),
      404,
      "Photo not found.",
    );
    expectRefusal(
      call("GET", `${INBOX}/${IN_APP}/attachments/att_other`),
      404,
      "Photo not found.",
    );
    expectRefusal(
      call("GET", `${INBOX}/${UNKNOWN}/attachments/att_receipt_1`),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
    expect(
      answer(call("GET", `${INBOX}/${SELF_SERVE}/attachments/att_receipt_2`)),
    ).toEqual({
      status: 200,
      body: {
        url: "/images/merchant-logos/gadgethub-th.png",
        expiresAt: "2026-10-30T05:05:00.000Z",
      },
    });
    expectRefusal(
      call("GET", `${INBOX}/${IN_APP}/attachments/att_receipt_2`),
      404,
      "Photo not found.",
    );
    expect(thread(SELF_SERVE).messages.at(-1)).toMatchObject({
      id: "66f6a1b2c3d4e5f6a7b8ca23",
      body: "",
      attachmentIds: ["att_receipt_2"],
      attachments: [
        {
          id: "att_receipt_2",
          width: 1200,
          height: 1600,
          contentType: "image/png",
        },
      ],
    });
  });

  it("I13 notes: newest first, 1 to 1000 characters, linked members only; any inbox:manage holder deletes", () => {
    const notes = (userId: string) =>
      (
        answer(call("GET", `${INBOX}/members/${userId}/notes`)).body as {
          items: Body[];
        }
      ).items;
    expect(notes(PLOY)).toEqual([
      {
        id: "note_1",
        userId: PLOY,
        text: "Asked about a missing Shopee order on 27 Sep.",
        createdAt: "2026-09-27T03:20:00.000Z",
        authorId: "a3",
        authorLabel: "support@gogocash.co",
      },
    ]);
    const added = answer(
      call(
        "POST",
        `${INBOX}/members/${PLOY}/notes`,
        {},
        { text: "  Called back on 28 Sep.  " },
      ),
    );
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      userId: PLOY,
      text: "Called back on 28 Sep.",
      authorId: "mock-admin",
      authorLabel: "mock-admin@gogocash.co",
    });
    expect(notes(PLOY).map((note) => note.text)).toEqual([
      "Called back on 28 Sep.",
      "Asked about a missing Shopee order on 27 Sep.",
    ]);
    expect(notes(KRIT)).toEqual([]);
    for (const text of ["", "   ", "x".repeat(1001), 7]) {
      expectRefusal(
        call("POST", `${INBOX}/members/${PLOY}/notes`, {}, { text }),
        400,
        ADMIN_V2_INBOX_NOTE_MESSAGE,
      );
    }
    expect(
      answer(
        call(
          "POST",
          `${INBOX}/members/${PLOY}/notes`,
          {},
          { text: "x".repeat(1000) },
        ),
      ).status,
    ).toBe(201);
    expectRefusal(
      call("POST", `${INBOX}/members/${UNKNOWN}/notes`, {}, { text: "Hi" }),
      404,
      "User not found.",
    );
    expectRefusal(
      call("GET", `${INBOX}/members/${UNKNOWN}/notes`),
      404,
      "User not found.",
    );
    expect(
      answer(
        call(
          "DELETE",
          `${INBOX}/members/${PLOY}/notes/note_1`,
          {},
          undefined,
          "editor",
        ),
      ),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(notes(PLOY).map((note) => note.id)).not.toContain("note_1");
    expectRefusal(
      call("DELETE", `${INBOX}/members/${PLOY}/notes/note_1`),
      404,
      "Note not found.",
    );
    expectRefusal(
      call(
        "DELETE",
        `${INBOX}/members/${KRIT}/notes/${String((added.body as Body).id)}`,
      ),
      404,
      "Note not found.",
    );
  });

  it("I14 saved replies: by title, 1 to 60 and 1 to 5000 characters, unknown ids", () => {
    const titles = () =>
      (
        answer(call("GET", `${INBOX}/saved-replies`)).body as { items: Body[] }
      ).items.map((reply) => reply.title);
    expect(titles()).toEqual(["Missing cashback", "Withdrawal time"]);
    const added = answer(
      call(
        "POST",
        `${INBOX}/saved-replies`,
        {},
        { title: " Coupon help ", body: " Open the coupon, then Use now. " },
      ),
    );
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      title: "Coupon help",
      body: "Open the coupon, then Use now.",
      updatedByLabel: "mock-admin@gogocash.co",
    });
    expect(titles()).toEqual([
      "Coupon help",
      "Missing cashback",
      "Withdrawal time",
    ]);
    const changed = answer(
      call(
        "PUT",
        `${INBOX}/saved-replies/reply_1`,
        {},
        { title: "Withdrawal times", body: "We will check it today." },
      ),
    );
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      id: "reply_1",
      title: "Withdrawal times",
      body: "We will check it today.",
      updatedByLabel: "mock-admin@gogocash.co",
    });
    const bad = [
      { title: "", body: "x" },
      { title: "x".repeat(61), body: "x" },
      { title: "x", body: "  " },
      { title: "x", body: "x".repeat(5001) },
      { title: 5, body: "x" },
    ];
    for (const body of bad) {
      expectRefusal(
        call("POST", `${INBOX}/saved-replies`, {}, body),
        400,
        ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
      );
      expectRefusal(
        call("PUT", `${INBOX}/saved-replies/reply_2`, {}, body),
        400,
        ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
      );
    }
    expect(
      answer(
        call(
          "POST",
          `${INBOX}/saved-replies`,
          {},
          { title: "x".repeat(60), body: "x".repeat(5000) },
        ),
      ).status,
    ).toBe(201);
    expectRefusal(
      call(
        "PUT",
        `${INBOX}/saved-replies/reply_9`,
        {},
        { title: "Hi", body: "Hello" },
      ),
      404,
      "Saved reply not found.",
    );
    expectRefusal(
      call("DELETE", `${INBOX}/saved-replies/reply_9`),
      404,
      "Saved reply not found.",
    );
    expect(answer(call("DELETE", `${INBOX}/saved-replies/reply_2`))).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(titles()).not.toContain("Missing cashback");
  });

  it("I15 saved replies: the 101st is refused", () => {
    for (let n = 0; n < 98; n += 1) {
      expect(
        answer(
          call(
            "POST",
            `${INBOX}/saved-replies`,
            {},
            { title: `Reply ${n}`, body: "Hi" },
          ),
        ).status,
      ).toBe(201);
    }
    expectRefusal(
      call(
        "POST",
        `${INBOX}/saved-replies`,
        {},
        { title: "One more", body: "Hi" },
      ),
      409,
      ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
    );
    expect(
      (answer(call("GET", `${INBOX}/saved-replies`)).body as { items: Body[] })
        .items,
    ).toHaveLength(100);
  });

  it("I16 roles: writes need support and inbox:manage; reads need viewer or inbox:view", () => {
    const writes: [string, string, unknown?][] = [
      ["POST", `${INBOX}/${IN_APP}/unread`],
      ["POST", `${INBOX}/${IN_APP}/following`, { following: true }],
      ["POST", `${INBOX}/${IN_APP}/alerts`, { muted: true }],
      ["POST", `${INBOX}/${IN_APP}/block`, { reason: "Spam" }],
      ["DELETE", `${INBOX}/${IN_APP}/block`],
      ["POST", `${INBOX}/${IN_APP}/read`],
      ["POST", `${INBOX}/${LINE}/send`, { body: "Hi" }],
      ["POST", `${INBOX}/members/${PLOY}/notes`, { text: "Called" }],
      ["DELETE", `${INBOX}/members/${PLOY}/notes/note_1`],
      ["POST", `${INBOX}/saved-replies`, { title: "Hi", body: "Hello" }],
      ["PUT", `${INBOX}/saved-replies/reply_1`, { title: "Hi", body: "Hello" }],
      ["DELETE", `${INBOX}/saved-replies/reply_2`],
    ];
    createRole({ label: "Inbox reader", permissions: ["inbox:view"] });
    for (const role of ["viewer", "accountant", "inbox_reader"]) {
      for (const [method, path, body] of writes) {
        expectRefusal(call(method, path, {}, body, role), 403, FORBIDDEN);
      }
    }
    for (const [method, path, body] of writes) {
      expect(
        answer(call(method, path, {}, body, "editor")).status,
        `editor ${method} ${path}`,
      ).toBeLessThan(300);
    }
    createRole({
      label: "Inbox agent",
      permissions: ["inbox:view", "inbox:manage"],
    });
    expect(
      answer(
        call("POST", `${INBOX}/${IN_APP}/unread`, {}, undefined, "inbox_agent"),
      ).status,
    ).toBe(200);
    const reads: [string, Record<string, string>][] = [
      [INBOX, PAGED],
      [`${INBOX}/${IN_APP}`, PAGED],
      [`${INBOX}/${IN_APP}/attachments/att_receipt_1`, {}],
      [`${INBOX}/members/${PLOY}/notes`, {}],
      [`${INBOX}/saved-replies`, {}],
    ];
    createRole({ label: "Store reader", permissions: ["orders:view"] });
    for (const [path, query] of reads) {
      for (const role of ["viewer", "accountant", "inbox_reader"]) {
        expect(
          answer(call("GET", path, query, undefined, role)).status,
          `${role} ${path}`,
        ).toBe(200);
      }
      expectRefusal(
        call("GET", path, query, undefined, "store_reader"),
        403,
        FORBIDDEN,
      );
    }
  });

  it("I17 drawn states: empty reads, ignored on writes, error and refused", () => {
    setState("inbox-list", "empty");
    expect(page()).toEqual({ items: [], next_cursor: null });
    setState("inbox-thread", "empty");
    expectRefusal(
      call("GET", `${INBOX}/${IN_APP}`, PAGED),
      404,
      ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
    );
    setState("inbox-photo", "empty");
    expectRefusal(
      call("GET", `${INBOX}/${IN_APP}/attachments/att_receipt_1`),
      404,
      "Photo not found.",
    );
    setState("inbox-notes", "empty");
    expect(answer(call("GET", `${INBOX}/members/${PLOY}/notes`)).body).toEqual({
      items: [],
    });
    setState("inbox-saved-replies", "empty");
    expect(answer(call("GET", `${INBOX}/saved-replies`)).body).toEqual({
      items: [],
    });
    setState("inbox-block", "empty");
    expect(
      answer(call("POST", `${INBOX}/${IN_APP}/block`, {}, { reason: "Spam" }))
        .status,
    ).toBe(200);
    setState("inbox-send", "error");
    expectRefusal(
      call("POST", `${INBOX}/${LINE}/send`, {}, { body: "Hi" }),
      500,
      "Internal server error",
    );
    vi.unstubAllEnvs();
    expect(thread(LINE).messages).toHaveLength(1);
    setState("inbox-note-add", "refused");
    expectRefusal(
      call("POST", `${INBOX}/members/${PLOY}/notes`, {}, { text: "Hi" }),
      403,
      FORBIDDEN,
    );
  });

  it("I18 returns null for the inbox routes the classic handlers keep", () => {
    const classic: [string, string, Record<string, string>][] = [
      ["GET", INBOX, {}],
      ["GET", `${INBOX}/${IN_APP}`, {}],
      ["GET", `${INBOX}/summary`, PAGED],
      ["POST", `${INBOX}/${IN_APP}/link`, {}],
      ["POST", `${INBOX}/${IN_APP}/close`, {}],
      ["POST", `${INBOX}/${IN_APP}/mute`, {}],
      ["POST", `${INBOX}/${IN_APP}/constructor`, {}],
      ["PUT", `${INBOX}/${IN_APP}/block`, {}],
      ["GET", `${INBOX}/members/${PLOY}`, {}],
      ["GET", `${INBOX}/saved-replies/reply_1`, {}],
    ];
    for (const [method, path, query] of classic) {
      expect(call(method, path, query), `${method} ${path}`).toBeNull();
    }
  });

  it("I19 unread: a staff reply after read leaves the chat read", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T05:00:00.000Z"));
    expect(answer(call("POST", `${INBOX}/${IN_APP}/read`)).status).toBe(204);
    vi.setSystemTime(new Date("2026-10-30T05:01:00.000Z"));
    expect(
      answer(call("POST", `${INBOX}/${IN_APP}/send`, {}, { body: "Hi" }))
        .status,
    ).toBe(201);
    expect(rowOf(IN_APP)).toMatchObject({
      unread: false,
      lastMessageAt: "2026-10-30T05:01:00.000Z",
    });
  });
});
