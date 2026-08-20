import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listCategories } from "@admin/api/categoryApi";

function client(body: unknown = {}): AdminApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    request: vi.fn().mockResolvedValue(body),
  } as unknown as AdminApiClient;
}

describe("listCategories", () => {
  it("converts 0-indexed paging to 1-indexed", async () => {
    const c = client();
    await listCategories(c, { page: 2, pageSize: 20, search: "" });
    expect(c.request).toHaveBeenCalledWith("/admin/category?page=3&limit=20");
  });

  it("tolerates both a bare array and a {data,total} envelope", async () => {
    const rows = [{ _id: "1" }];
    await expect(
      listCategories(client(rows), { page: 0, pageSize: 20, search: "" }),
    ).resolves.toEqual({ rows, total: 1 });
    await expect(
      listCategories(client({ data: rows, total: 9 }), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
    ).resolves.toEqual({ rows, total: 9 });
  });

  it("falls back to the row count when total is absent", async () => {
    const rows = [{ _id: "1" }, { _id: "2" }];
    await expect(
      listCategories(client({ data: rows }), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
    ).resolves.toEqual({ rows, total: 2 });
  });

  it("does not fetch when the country assignment is empty", async () => {
    const c = client([{ _id: "1" }]);
    await expect(
      listCategories(c, { page: 0, pageSize: 20, search: "" }, []),
    ).resolves.toEqual({ rows: [], total: 0 });
    expect(c.request).not.toHaveBeenCalled();
  });

  it("propagates auth failure", async () => {
    const c = {
      login: vi.fn(),
      logout: vi.fn(),
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
    } as unknown as AdminApiClient;
    await expect(
      listCategories(c, { page: 0, pageSize: 20, search: "" }),
    ).rejects.toThrow(/not signed in/i);
  });
});
