import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listWithdrawals } from "@admin/api/withdrawApi";
import { resolveScreenTarget } from "@admin/migration/screenRegistry";

function client(body: unknown = {}): AdminApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    request: vi.fn().mockResolvedValue(body),
  } as unknown as AdminApiClient;
}

describe("withdraw screen reachability", () => {
  it("is NOT reachable natively — the money-path gate refuses it", () => {
    // The whole point of shipping this module dark: it exists and is tested,
    // but no operator can be routed to it without an explicit approval entry.
    expect(resolveScreenTarget("/withdraw")).toMatchObject({ target: "web" });
    expect(resolveScreenTarget("/withdraw/[id]")).toMatchObject({
      target: "web",
    });
  });
});

describe("listWithdrawals", () => {
  it("converts 0-indexed paging to 1-indexed", async () => {
    const c = client();
    await listWithdrawals(c, { page: 1, pageSize: 20, search: "" });
    expect(c.request).toHaveBeenCalledWith(
      "/admin/withdraw-all?page=2&limit=20",
    );
  });

  it("prefers an explicit total over the row count", async () => {
    const rows = [{ _id: "1" }];
    // Understating the number of withdrawals is a wrong number an operator
    // acts on, so rows.length is the last resort, not the first.
    await expect(
      listWithdrawals(client({ data: rows, total: 812 }), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
    ).resolves.toEqual({ rows, total: 812 });
    await expect(
      listWithdrawals(client({ data: rows, pagination: { total: 99 } }), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
    ).resolves.toEqual({ rows, total: 99 });
  });

  it("clamps market onto withdraw-all and skips an empty assignment", async () => {
    const c = client();
    await listWithdrawals(c, { page: 0, pageSize: 20, search: "" }, ["TH"]);
    expect(c.request).toHaveBeenCalledWith(
      "/admin/withdraw-all?page=1&limit=20&market=TH",
    );
    const empty = client();
    await expect(
      listWithdrawals(empty, { page: 0, pageSize: 20, search: "" }, []),
    ).resolves.toEqual({ rows: [], total: 0 });
    expect(empty.request).not.toHaveBeenCalled();
  });

  it("exposes no mutating operation", async () => {
    const api = await import("@admin/api/withdrawApi");
    // Approve/reject/retry must not exist here until the parallel-run gate has
    // been exercised against real data in a non-payout window.
    expect(Object.keys(api)).toEqual(["listWithdrawals"]);
  });

  it("propagates auth failure rather than showing an empty payout list", async () => {
    const c = {
      login: vi.fn(),
      logout: vi.fn(),
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
    } as unknown as AdminApiClient;
    await expect(
      listWithdrawals(c, { page: 0, pageSize: 20, search: "" }),
    ).rejects.toThrow(/not signed in/i);
  });
});
