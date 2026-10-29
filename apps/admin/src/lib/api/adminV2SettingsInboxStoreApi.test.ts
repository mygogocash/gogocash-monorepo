import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  checkShopSlug,
  createCustomRole,
  deleteCustomRole,
  getCatalogProducts,
  getEmailCatalog,
  getLegalLibrary,
  getRoleList,
  getStoreOrders,
  saveCatalogProductStock,
  setStoreOrderStatus,
  updateCustomRole,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import client from "@/lib/axios/client";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const put = vi.mocked(client.put);
const del = vi.mocked(client.delete);

type Reply = Awaited<ReturnType<typeof client.get>>;
/** An axios reply: only `data` matters to the client. */
const reply = (data: unknown) => ({ data }) as Reply;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Admin v2 Phase 6 client (#4380)", () => {
  it("getStoreOrders sends the query as params", async () => {
    get.mockResolvedValueOnce(reply([{ _id: "d1" }]));
    await expect(
      getStoreOrders({ status: "paid", limit: 20 }),
    ).resolves.toEqual([{ _id: "d1" }]);
    expect(get).toHaveBeenCalledWith("/admin/commerce/orders", {
      params: { status: "paid", limit: 20 },
    });
  });

  it("setStoreOrderStatus puts the status to the encoded order path", async () => {
    put.mockResolvedValueOnce(reply({ _id: "a/b", status: "processing" }));
    await expect(
      setStoreOrderStatus("a/b", { status: "processing" }),
    ).resolves.toEqual({ _id: "a/b", status: "processing" });
    expect(put).toHaveBeenCalledWith("/admin/commerce/orders/a%2Fb/status", {
      status: "processing",
    });
  });

  it("getCatalogProducts sends the filters as params", async () => {
    get.mockResolvedValueOnce(reply([{ _id: "p1" }]));
    await expect(
      getCatalogProducts({ shop_slug: "gadgethub" }),
    ).resolves.toEqual([{ _id: "p1" }]);
    expect(get).toHaveBeenCalledWith("/admin/catalog/products", {
      params: { shop_slug: "gadgethub" },
    });
  });

  it("saveCatalogProductStock puts the stock save with its expected_updated_at", async () => {
    const body = {
      inventory_quantity: 3,
      expected_updated_at: "2026-10-28T09:30:00.000Z",
    };
    put.mockResolvedValueOnce(reply({ _id: "p1", inventory_quantity: 3 }));
    await expect(saveCatalogProductStock("p1", body)).resolves.toEqual({
      _id: "p1",
      inventory_quantity: 3,
    });
    expect(put).toHaveBeenCalledWith("/admin/catalog/products/p1", body);
  });

  it("checkShopSlug sends the name and the brand as params", async () => {
    get.mockResolvedValueOnce(
      reply({ slug: "new-shop", available: true, reason: null }),
    );
    await expect(
      checkShopSlug({ slug: "New Shop", brand_id: "cs1" }),
    ).resolves.toEqual({
      slug: "new-shop",
      available: true,
      reason: null,
    });
    expect(get).toHaveBeenCalledWith("/admin/catalog/shops/slug-check", {
      params: { slug: "New Shop", brand_id: "cs1" },
    });
  });

  it("getLegalLibrary reads the legal list", async () => {
    get.mockResolvedValueOnce(reply({ documents: [], revisions: [] }));
    await expect(getLegalLibrary()).resolves.toEqual({
      documents: [],
      revisions: [],
    });
    expect(get).toHaveBeenCalledWith("/admin/legal-documents");
  });

  it("getRoleList reads the roles", async () => {
    get.mockResolvedValueOnce(reply({ data: [] }));
    await expect(getRoleList()).resolves.toEqual({ data: [] });
    expect(get).toHaveBeenCalledWith("/admin/roles");
  });

  it("createCustomRole posts the role", async () => {
    const body = { label: "Support lead", permissions: ["inbox:view"] };
    post.mockResolvedValueOnce(reply({ id: "support_lead", adminCount: 0 }));
    await expect(createCustomRole(body)).resolves.toEqual({
      id: "support_lead",
      adminCount: 0,
    });
    expect(post).toHaveBeenCalledWith("/admin/roles", body);
  });

  it("updateCustomRole puts the change to the encoded role path", async () => {
    put.mockResolvedValueOnce(reply({ id: "support lead", label: "Leads" }));
    await expect(
      updateCustomRole("support lead", { label: "Leads" }),
    ).resolves.toEqual({
      id: "support lead",
      label: "Leads",
    });
    expect(put).toHaveBeenCalledWith("/admin/roles/support%20lead", {
      label: "Leads",
    });
  });

  it("deleteCustomRole deletes the role path", async () => {
    del.mockResolvedValueOnce(reply({ ok: true, id: "support_lead" }));
    await expect(deleteCustomRole("support_lead")).resolves.toEqual({
      ok: true,
      id: "support_lead",
    });
    expect(del).toHaveBeenCalledWith("/admin/roles/support_lead");
  });

  it("getEmailCatalog reads the message catalog", async () => {
    get.mockResolvedValueOnce(reply({ events: [] }));
    await expect(getEmailCatalog()).resolves.toEqual({ events: [] });
    expect(get).toHaveBeenCalledWith("/admin/emails/catalog");
  });
});
