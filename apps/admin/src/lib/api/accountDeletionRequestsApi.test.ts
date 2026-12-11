import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: api }));

import {
  DeletionRequestsNotOnServerError,
  listAccountDeletionRequests,
} from "./accountDeletionRequestsApi";

const ROW = {
  _id: "u3",
  username: "anna_lee_3",
  email: "anna_lee_3@example.com",
  market: "TH",
  deletion_requested_at: "2026-10-28T05:00:00.000Z",
  deletion_scheduled_for: "2026-11-27T05:00:00.000Z",
};

describe("listAccountDeletionRequests", () => {
  beforeEach(() => {
    api.get.mockReset();
  });

  it("asks the member list for pending deletions only, on the page asked for", async () => {
    api.get.mockResolvedValue({
      data: {
        data: [ROW],
        pagination: { page: 2, limit: 25, total: 26, totalPages: 2 },
        truncated: false,
      },
    });

    const page = await listAccountDeletionRequests({ page: 2, limit: 25 });

    expect(api.get).toHaveBeenCalledWith(
      "/user?deletion=pending&page=2&limit=25",
    );
    expect(page).toEqual({
      data: [ROW],
      pagination: { page: 2, limit: 25, total: 26, totalPages: 2 },
      truncated: false,
    });
  });

  it("refuses an older server's answer: its rows are the whole member list", async () => {
    // A server without the list ignores `deletion` and sends every member.
    api.get.mockResolvedValue({
      data: {
        data: [ROW, { ...ROW, _id: "u4", deletion_scheduled_for: null }],
        pagination: { page: 1, limit: 25, total: 1108, totalPages: 45 },
      },
    });

    await expect(
      listAccountDeletionRequests({ page: 1, limit: 25 }),
    ).rejects.toBeInstanceOf(DeletionRequestsNotOnServerError);
  });

  it("reads missing or broken counts as none, never as NaN", async () => {
    api.get.mockResolvedValue({
      data: {
        data: "not a list",
        pagination: { total: -3, totalPages: "2" },
        truncated: true,
      },
    });

    const page = await listAccountDeletionRequests({ page: 1, limit: 10 });

    expect(page).toEqual({
      data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
      truncated: true,
    });
  });
});
