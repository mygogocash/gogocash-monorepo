import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: mockClient,
}));

import { getRewardGivers, getRewardHistory } from "./adminModulesApi";

const ADMIN_ID = "ab".repeat(12);

describe("Given rewards filters client (#4178)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("getRewardHistory sends given_by and q with the other filters", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
    });

    await getRewardHistory({
      page: 1,
      limit: 20,
      kind: "compensation",
      given_by: ADMIN_ID,
      q: "Shopee #EXAMPLE123",
    });

    expect(mockClient.get).toHaveBeenCalledWith("/admin/rewards", {
      params: {
        page: 1,
        limit: 20,
        kind: "compensation",
        given_by: ADMIN_ID,
        q: "Shopee #EXAMPLE123",
      },
    });
  });

  it("getRewardGivers reads the Given by list and returns its rows", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: { data: [{ id: ADMIN_ID, name: "arun.w" }] },
    });

    await expect(getRewardGivers()).resolves.toEqual([
      { id: ADMIN_ID, name: "arun.w" },
    ]);
    expect(mockClient.get).toHaveBeenCalledWith("/admin/rewards/givers");
  });

  it("getRewardGivers returns no rows for a body without data", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(getRewardGivers()).resolves.toEqual([]);
  });
});
