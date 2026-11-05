import { beforeEach, describe, expect, it, vi } from "vitest";

import { releaseRewardKey } from "./adminV2RewardKeyReleaseApi";

const post = vi.hoisted(() => vi.fn());

vi.mock("@/lib/axios/client", () => ({ default: { post } }));

describe("releaseRewardKey (#5484)", () => {
  beforeEach(() => {
    post.mockReset();
  });

  it("posts the key and the reason alone to the release path, with the signed-in admin as the expected actor, and returns the answer unread", async () => {
    const answer = {
      key: "admin-reward:abc",
      user: "665f0c0ffee0e00000000001",
      refusal: "account_closed",
      release_id: "665f0c0ffee0e00000000002",
      released_at: "2026-11-04T05:00:00.000Z",
    };
    post.mockResolvedValue({ data: answer });

    await expect(
      releaseRewardKey("admin-reward:abc", "Closed account", "acct-1"),
    ).resolves.toBe(answer);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      "/admin/rewards/key-release",
      { key: "admin-reward:abc", reason: "Closed account" },
      { headers: { "X-Expected-Admin-Id": "acct-1" } },
    );
  });

  it("lets a refusal through as thrown, so the page shows the server's words", async () => {
    const refusal = Object.assign(new Error("Request failed"), {
      response: { status: 403, data: { code: "REWARD_KEY_RELEASE_BY_ASKER" } },
    });
    post.mockRejectedValue(refusal);

    await expect(
      releaseRewardKey("admin-reward:abc", "Closed account", "admin-1"),
    ).rejects.toBe(refusal);
  });
});
