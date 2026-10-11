import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * รายการโปรด (owner, 2026-10-11, picked 1): the server keeps saved Xtra shops and saved
 * products the same way — PUT to save, DELETE to remove, a list per kind. Products are
 * the Discover samples today, saved by their id.
 */
const api = vi.hoisted(() => ({ delete: vi.fn(), get: vi.fn(), put: vi.fn() }));

vi.mock("@mobile/api/sharedClient", () => ({ getSharedMobileApiClient: async () => api }));

import { fetchSavedProducts, fetchSavedShops, setSavedItem } from "@mobile/account/savedItemsResource";

const identity = { accountId: "user-1", provider: "e2e" } as never;

function shopRow(shopId: number, shopName: string) {
  return { cashbackRate: 0.5, offerId: "offer-1", savedAt: "2026-10-11T00:00:00.000Z", shopId, shopLink: "https://shopee.co.th/shop/1", shopName };
}

beforeEach(() => {
  api.get.mockReset();
  api.put.mockReset();
  api.delete.mockReset();
});

describe("setSavedItem", () => {
  it("given a shop to save > then PUT /saved/shops/<shopId> for this member", async () => {
    api.put.mockResolvedValue({ kind: "shop", ref: "123", saved: true });

    await setSavedItem({ apiUrl: "http://api", kind: "shop", ref: "123", requestIdentity: identity, saved: true });

    expect(api.put).toHaveBeenCalledWith("/saved/shops/123", undefined, undefined, { expectedSessionIdentity: identity });
  });

  it("given a product to remove > then DELETE /saved/products/<ref>, the ref kept safe in the path", async () => {
    api.delete.mockResolvedValue({ kind: "product", ref: "earbuds", saved: false });

    await setSavedItem({ apiUrl: "http://api", kind: "product", ref: "ear buds", requestIdentity: identity, saved: false });

    expect(api.delete).toHaveBeenCalledWith("/saved/products/ear%20buds", undefined, { expectedSessionIdentity: identity });
  });

  it("given the server refuses > then the error reaches the caller (the heart rolls back)", async () => {
    api.put.mockRejectedValue(new Error("409"));

    await expect(setSavedItem({ apiUrl: "http://api", kind: "shop", ref: "1", requestIdentity: identity, saved: true })).rejects.toThrow("409");
  });
});

describe("fetchSavedShops", () => {
  it("given two pages > then every saved shop, newest first, as shop cards with their ids", async () => {
    api.get.mockImplementation(async (path: string) =>
      path.includes("page=1")
        ? { data: [shopRow(1, "B&W.th")], page: 1, total: 2, totalPages: 2 }
        : { data: [shopRow(2, "BoxHero")], page: 2, total: 2, totalPages: 2 },
    );

    const saved = await fetchSavedShops({ apiUrl: "http://api", regionCode: "TH", requestIdentity: identity });

    expect(saved.refs).toEqual(["1", "2"]);
    expect(saved.stores.map((store) => store.brand)).toEqual(["B&W.th", "BoxHero"]);
    const first = new URL(api.get.mock.calls[0][0], "http://api");
    expect(first.pathname).toBe("/saved/shops");
    expect(first.searchParams.get("country")).toBe("TH");
    expect(first.searchParams.get("limit")).toBe("100");
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("given a member with many saved shops > then it stops at the server's 500 (5 pages)", async () => {
    api.get.mockImplementation(async (path: string) => ({
      data: [shopRow(Number(new URL(path, "http://api").searchParams.get("page")), "Shop")],
      total: 900,
      totalPages: 9,
    }));

    await fetchSavedShops({ apiUrl: "http://api", regionCode: "TH", requestIdentity: identity });

    expect(api.get).toHaveBeenCalledTimes(5);
  });
});

describe("fetchSavedProducts", () => {
  it("given saved samples > then their ids, newest first", async () => {
    api.get.mockResolvedValue({ data: [{ ref: "pack", savedAt: "x" }, { ref: "earbuds", savedAt: "y" }], total: 2, totalPages: 1 });

    const saved = await fetchSavedProducts({ apiUrl: "http://api", requestIdentity: identity });

    expect(saved.refs).toEqual(["pack", "earbuds"]);
    expect(new URL(api.get.mock.calls[0][0], "http://api").pathname).toBe("/saved/products");
  });
});
