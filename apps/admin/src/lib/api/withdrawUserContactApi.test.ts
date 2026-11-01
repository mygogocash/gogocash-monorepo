import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import { deleteWithdrawUserData } from "./withdrawUserContactApi";

const MEMBER_ID = "69520564e1e210338c1d2b87";

describe("deleteWithdrawUserData (#4422)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the API answer, so the page can read its status and dates", async () => {
    const answer = {
      status: "already_scheduled",
      deletionScheduledFor: "2026-11-03T05:00:00.000Z",
      anonymizedAt: null,
    };
    // The axios client resolves the whole response; the API body is `data`.
    mockClient.post.mockResolvedValue({ data: answer, status: 201 });

    await expect(
      deleteWithdrawUserData({ userId: MEMBER_ID }),
    ).resolves.toEqual(answer);
    expect(mockClient.post).toHaveBeenCalledWith("/withdraw/delete-user-data", {
      userId: MEMBER_ID,
    });
  });
});
