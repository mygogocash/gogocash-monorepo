import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import {
  listCatalogBanners,
  listCatalogProducts,
  listCatalogShops,
  listCommerceOrders,
} from "@admin/api/catalogApi";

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

describe("catalog endpoints", () => {
  it("maps each collection to its own path", async () => {
    for (const [fn, path] of [
      [listCatalogBanners, "/admin/catalog/banners"],
      [listCatalogShops, "/admin/catalog/shops"],
      [listCatalogProducts, "/admin/catalog/products"],
    ] as const) {
      const client = clientReturning([]);
      await fn(client);
      expect(client.request).toHaveBeenCalledWith(path);
    }
  });

  it("puts ORDERS under commerce, not catalog", async () => {
    // The route is /catalog/orders but the endpoint is /admin/commerce/orders.
    // Deriving the endpoint from the route name 404s into an empty list, which
    // on an orders screen reads as "no orders today" rather than as a bug.
    const client = clientReturning([]);
    await listCommerceOrders(client);
    expect(client.request).toHaveBeenCalledWith("/admin/commerce/orders");
    expect(client.request).not.toHaveBeenCalledWith("/admin/catalog/orders");
  });
});

describe("bare array responses", () => {
  const shops = [{ _id: "s1", brand_name: "Acme" }, { _id: "s2" }];

  it("reads a BARE array — there is no data envelope on these", async () => {
    // Reading `.data` off an array yields undefined and an empty screen.
    await expect(listCatalogShops(clientReturning(shops))).resolves.toEqual({
      rows: shops,
      total: 2,
    });
  });

  it("derives total from the row count, since the server sends none", async () => {
    const { total } = await listCatalogProducts(
      clientReturning([{ _id: "p1" }, { _id: "p2" }, { _id: "p3" }]),
    );
    expect(total).toBe(3);
  });

  it("tolerates an envelope appearing later without breaking", async () => {
    await expect(
      listCatalogBanners(clientReturning({ data: [{ _id: "b1" }] })),
    ).resolves.toEqual({ rows: [{ _id: "b1" }], total: 1 });
  });

  it("returns empty rather than throwing on an unexpected shape", async () => {
    await expect(listCatalogShops(clientReturning(null))).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listCatalogShops(clientReturning({}))).resolves.toEqual({
      rows: [],
      total: 0,
    });
  });

  it("propagates auth failure rather than showing an empty catalogue", async () => {
    const client = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(listCommerceOrders(client)).rejects.toThrow(/not signed in/i);
  });

  it("does not fetch when the country assignment is empty", async () => {
    const client = clientReturning([{ _id: "leak" }]);
    await expect(listCatalogShops(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listCommerceOrders(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    expect(client.request).not.toHaveBeenCalled();
  });

  it("still fetches worldwide banners for a country assignment", async () => {
    const client = clientReturning([{ _id: "b1" }]);
    await expect(listCatalogBanners(client, ["TH"])).resolves.toEqual({
      rows: [{ _id: "b1" }],
      total: 1,
    });
    expect(client.request).toHaveBeenCalledWith("/admin/catalog/banners");
  });
});
