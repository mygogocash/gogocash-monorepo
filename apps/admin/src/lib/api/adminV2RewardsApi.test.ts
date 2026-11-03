import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminV2RewardGiveRow } from "@gogocash/contracts";

import { giveRewardList } from "./adminV2RewardsApi";

const post = vi.hoisted(() => vi.fn());

vi.mock("@/lib/axios/client", () => ({ default: { post } }));

describe("giveRewardList (#4373 slice 2a)", () => {
  beforeEach(() => {
    post.mockReset();
  });

  it("posts the rows to the list give with the signed-in admin as the expected actor, and returns the answer unread", async () => {
    const answer = {
      results: [],
      counts: { paid: 0, scheduled: 0, not_given: 0 },
    };
    post.mockResolvedValue({ data: answer });
    const rows: AdminV2RewardGiveRow[] = [
      {
        key: "admin-reward:k1",
        user: "665f0c0ffee00000000000a1",
        reward_kind: "giveaway",
        reason: "Quiz winner",
        amount: "30",
        currency: "THB",
      },
    ];
    await expect(giveRewardList(rows, "admin-1")).resolves.toBe(answer);
    expect(post).toHaveBeenCalledWith(
      "/admin/rewards/give",
      { rows },
      { headers: { "X-Expected-Admin-Id": "admin-1" } },
    );
  });
});
