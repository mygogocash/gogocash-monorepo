import { beforeEach, describe, expect, it, vi } from "vitest";

import { cancelScheduledReward } from "./adminV2RewardCancelApi";

const post = vi.hoisted(() => vi.fn());

vi.mock("@/lib/axios/client", () => ({ default: { post } }));

const SCHEDULED_ID = "665f0c0ffee0e00000000001";

describe("cancelScheduledReward (#4373 slice 2b)", () => {
  beforeEach(() => {
    post.mockReset();
  });

  it("posts the reason alone to the payout's cancel path, with the signed-in admin as the expected actor, and returns the answer unread", async () => {
    const row = { scheduled_id: SCHEDULED_ID, status: "cancelled" };
    post.mockResolvedValue({ data: row });
    await expect(
      cancelScheduledReward(SCHEDULED_ID, "Wrong member", "admin-1"),
    ).resolves.toBe(row);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      "/admin/rewards/scheduled/665f0c0ffee0e00000000001/cancel",
      { reason: "Wrong member" },
      { headers: { "X-Expected-Admin-Id": "admin-1" } },
    );
  });
});
