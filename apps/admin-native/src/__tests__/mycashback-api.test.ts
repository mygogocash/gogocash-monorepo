import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listMyCashbackUsers } from "@admin/api/myCashbackApi";

function client(body: unknown = {}): AdminApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    request: vi.fn().mockResolvedValue(body),
  } as unknown as AdminApiClient;
}

describe("listMyCashbackUsers", () => {
  it("POSTs a JSON body, not a query string", async () => {
    const c = client();
    await listMyCashbackUsers(c, { page: 0, pageSize: 20, search: "x" });

    const [path, init] = (c.request as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(path).toBe("/admin/list-mycashback-users");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ page: 1, limit: 20, search: "x" });
  });

  it("converts 0-indexed paging to the API's 1-indexed page", async () => {
    const c = client();
    await listMyCashbackUsers(c, { page: 4, pageSize: 25, search: "" });
    const [, init] = (c.request as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ page: 5, limit: 25 });
  });

  it("reads total from pagination, not the row count", async () => {
    const rows = [{ _id: "1" }, { _id: "2" }];
    await expect(
      listMyCashbackUsers(client({ data: rows, pagination: { total: 500 } }), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
      // Using rows.length would cap paging at one page and hide 498 users.
    ).resolves.toEqual({ rows, total: 500 });
  });

  it("degrades to empty on a missing envelope", async () => {
    await expect(
      listMyCashbackUsers(client({}), { page: 0, pageSize: 20, search: "" }),
    ).resolves.toEqual({ rows: [], total: 0 });
  });

  it("does not fetch when the country assignment is empty", async () => {
    const c = client({ data: [{ _id: "1" }] });
    await expect(
      listMyCashbackUsers(c, { page: 0, pageSize: 20, search: "" }, []),
    ).resolves.toEqual({ rows: [], total: 0 });
    expect(c.request).not.toHaveBeenCalled();
  });

  it("propagates auth failure rather than rendering an empty list", async () => {
    const c = {
      login: vi.fn(),
      logout: vi.fn(),
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
    } as unknown as AdminApiClient;
    await expect(
      listMyCashbackUsers(c, { page: 0, pageSize: 20, search: "" }),
    ).rejects.toThrow(/not signed in/i);
  });
});
