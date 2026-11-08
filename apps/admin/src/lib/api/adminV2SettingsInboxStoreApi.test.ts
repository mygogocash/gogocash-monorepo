import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  addInboxNote,
  addSavedReply,
  blockInboxThread,
  checkShopSlug,
  createCustomRole,
  deleteCustomRole,
  deleteInboxNote,
  deleteSavedReply,
  getCatalogProducts,
  getEmailCatalog,
  getEmailPreview,
  getInboxNotes,
  getInboxPhotoLink,
  getInboxThread,
  getInboxThreads,
  getLegalLibrary,
  getRoleList,
  getSavedReplies,
  getStoreOrders,
  markInboxThreadRead,
  markInboxThreadUnread,
  saveCatalogProductStock,
  sendInboxReply,
  setInboxThreadAlerts,
  setInboxThreadFollowing,
  setStoreOrderStatus,
  unblockInboxThread,
  updateCustomRole,
  updateSavedReply,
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

  it("getEmailPreview reads one message's preview with its language and format (#5723)", async () => {
    const answer = { key: "withdrawal.paid", body: "<!DOCTYPE html>" };
    get.mockResolvedValueOnce(reply(answer));
    await expect(
      getEmailPreview("withdrawal.paid", { locale: "th", format: "text" }),
    ).resolves.toEqual(answer);
    expect(get).toHaveBeenCalledWith(
      "/admin/emails/templates/withdrawal.paid/preview",
      { params: { locale: "th", format: "text" } },
    );
  });

  it("getEmailPreview encodes the key into the path (#5723)", async () => {
    get.mockResolvedValueOnce(reply({}));
    await getEmailPreview("a/b?c", { locale: "en", format: "html" });
    expect(get).toHaveBeenCalledWith(
      "/admin/emails/templates/a%2Fb%3Fc/preview",
      { params: { locale: "en", format: "html" } },
    );
  });
});

describe("Admin v2 Phase 6 client: the Customer inbox (#4380, #4273)", () => {
  const T = "t/1";
  const AT = "/admin/customer-inbox/t%2F1";
  const NOTES = "/admin/customer-inbox/members/u1/notes";
  const REPLIES = "/admin/customer-inbox/saved-replies";

  it("K1 getInboxThreads asks for the paged list with its filters", async () => {
    get.mockResolvedValueOnce(reply({ items: [], next_cursor: null }));
    await expect(
      getInboxThreads({ channel: "line_oa", search: "ploy", limit: 20 }),
    ).resolves.toEqual({ items: [], next_cursor: null });
    expect(get).toHaveBeenCalledWith("/admin/customer-inbox", {
      params: { channel: "line_oa", search: "ploy", limit: 20, paged: "1" },
    });
  });

  it("K2 getInboxThread asks for one paged chat at its encoded path", async () => {
    get.mockResolvedValueOnce(reply({ next_before: null }));
    await expect(getInboxThread(T, { before: "o2" })).resolves.toEqual({
      next_before: null,
    });
    expect(get).toHaveBeenCalledWith(AT, {
      params: { before: "o2", paged: "1" },
    });
  });

  it("K3 markInboxThreadUnread posts to unread", async () => {
    post.mockResolvedValueOnce(reply({ ok: true, unread: true }));
    await expect(markInboxThreadUnread(T)).resolves.toEqual({
      ok: true,
      unread: true,
    });
    expect(post).toHaveBeenCalledWith(`${AT}/unread`);
  });

  it("K4 setInboxThreadFollowing posts the flag", async () => {
    post.mockResolvedValueOnce(reply({ ok: true, following: true }));
    await expect(
      setInboxThreadFollowing(T, { following: true }),
    ).resolves.toEqual({ ok: true, following: true });
    expect(post).toHaveBeenCalledWith(`${AT}/following`, { following: true });
  });

  it("K5 setInboxThreadAlerts posts muted", async () => {
    post.mockResolvedValueOnce(reply({ ok: true, alertsMuted: true }));
    await expect(setInboxThreadAlerts(T, { muted: true })).resolves.toEqual({
      ok: true,
      alertsMuted: true,
    });
    expect(post).toHaveBeenCalledWith(`${AT}/alerts`, { muted: true });
  });

  it("K6 blockInboxThread posts the reason", async () => {
    post.mockResolvedValueOnce(reply({ ok: true, block: null }));
    await expect(blockInboxThread(T, { reason: "Spam" })).resolves.toEqual({
      ok: true,
      block: null,
    });
    expect(post).toHaveBeenCalledWith(`${AT}/block`, { reason: "Spam" });
  });

  it("K7 unblockInboxThread deletes the block", async () => {
    del.mockResolvedValueOnce(reply({ ok: true, block: null }));
    await expect(unblockInboxThread(T)).resolves.toEqual({
      ok: true,
      block: null,
    });
    expect(del).toHaveBeenCalledWith(`${AT}/block`);
  });

  it("K8 markInboxThreadRead posts to read and answers nothing", async () => {
    post.mockResolvedValueOnce(reply(""));
    await expect(markInboxThreadRead(T)).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledWith(`${AT}/read`);
  });

  it("K9 sendInboxReply posts the reply", async () => {
    const body = {
      body: "Hi",
      client_request_id: "3f6c2a1e-5b7d-4c8e-9a0b-1c2d3e4f5a6b",
    };
    post.mockResolvedValueOnce(reply({ ok: true, deliveredVia: "in_app" }));
    await expect(sendInboxReply(T, body)).resolves.toEqual({
      ok: true,
      deliveredVia: "in_app",
    });
    expect(post).toHaveBeenCalledWith(`${AT}/send`, body);
  });

  it("K10 getInboxPhotoLink reads the encoded photo path", async () => {
    get.mockResolvedValueOnce(
      reply({ url: "/x.png", expiresAt: "2026-10-30T05:05:00.000Z" }),
    );
    await expect(getInboxPhotoLink(T, "a/b")).resolves.toEqual({
      url: "/x.png",
      expiresAt: "2026-10-30T05:05:00.000Z",
    });
    expect(get).toHaveBeenCalledWith(`${AT}/attachments/a%2Fb`);
  });

  it("K11 getInboxNotes reads the member's notes", async () => {
    get.mockResolvedValueOnce(reply({ items: [] }));
    await expect(getInboxNotes("u1")).resolves.toEqual({ items: [] });
    expect(get).toHaveBeenCalledWith(NOTES);
  });

  it("K12 addInboxNote posts the note", async () => {
    post.mockResolvedValueOnce(reply({ id: "n1", text: "Called" }));
    await expect(addInboxNote("u1", { text: "Called" })).resolves.toEqual({
      id: "n1",
      text: "Called",
    });
    expect(post).toHaveBeenCalledWith(NOTES, { text: "Called" });
  });

  it("K13 deleteInboxNote deletes the encoded note path", async () => {
    del.mockResolvedValueOnce(reply({ ok: true }));
    await expect(deleteInboxNote("u1", "n 1")).resolves.toEqual({ ok: true });
    expect(del).toHaveBeenCalledWith(`${NOTES}/n%201`);
  });

  it("K14 getSavedReplies reads the team's replies", async () => {
    get.mockResolvedValueOnce(reply({ items: [] }));
    await expect(getSavedReplies()).resolves.toEqual({ items: [] });
    expect(get).toHaveBeenCalledWith(REPLIES);
  });

  it("K15 addSavedReply posts the reply", async () => {
    const body = { title: "Hi", body: "Hello" };
    post.mockResolvedValueOnce(reply({ id: "r1", ...body }));
    await expect(addSavedReply(body)).resolves.toEqual({ id: "r1", ...body });
    expect(post).toHaveBeenCalledWith(REPLIES, body);
  });

  it("K16 updateSavedReply puts to the encoded reply path", async () => {
    const body = { title: "Hi", body: "Hello" };
    put.mockResolvedValueOnce(reply({ id: "r 1", ...body }));
    await expect(updateSavedReply("r 1", body)).resolves.toEqual({
      id: "r 1",
      ...body,
    });
    expect(put).toHaveBeenCalledWith(`${REPLIES}/r%201`, body);
  });

  it("K17 deleteSavedReply deletes the reply path", async () => {
    del.mockResolvedValueOnce(reply({ ok: true }));
    await expect(deleteSavedReply("reply_1")).resolves.toEqual({ ok: true });
    expect(del).toHaveBeenCalledWith(`${REPLIES}/reply_1`);
  });
});
