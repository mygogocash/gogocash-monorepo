import { describe, expect, it, vi } from "vitest";

import {
  REWARDED_ADS_DAILY_BONUS_PLACEMENT,
  REWARDED_ADS_PERMIT_PATH,
  REWARDED_ADS_STATUS_PATH,
  createRewardedAdsApi,
  type RewardedAdsBaseClient,
} from "./rewardedAdsApi";

describe("rewardedAdsApi", () => {
  it("posts a daily-bonus permit and reads status", async () => {
    const post = vi.fn(async () => ({
      permitId: "permit-1",
      remainingToday: 4,
      expiresAt: "2026-09-02T10:15:00.000Z",
    }));
    const get = vi.fn(async () => ({
      remainingToday: 4,
      lastGrantAt: null,
      dailyCap: 5,
    }));
    const api = createRewardedAdsApi({
      get,
      post,
    } as unknown as RewardedAdsBaseClient);
    await expect(
      api.requestPermit({ placementId: REWARDED_ADS_DAILY_BONUS_PLACEMENT }),
    ).resolves.toEqual({
      permitId: "permit-1",
      remainingToday: 4,
      expiresAt: "2026-09-02T10:15:00.000Z",
    });
    expect(post).toHaveBeenCalledWith(REWARDED_ADS_PERMIT_PATH, {
      placementId: "daily_bonus",
    });
    await expect(api.getStatus()).resolves.toEqual({
      remainingToday: 4,
      lastGrantAt: null,
      dailyCap: 5,
    });
    expect(get).toHaveBeenCalledWith(REWARDED_ADS_STATUS_PATH);
  });

  it("rejects a malformed permit payload", async () => {
    const api = createRewardedAdsApi({
      get: vi.fn(),
      post: vi.fn(async () => ({ ok: true })),
    } as unknown as RewardedAdsBaseClient);
    await expect(
      api.requestPermit({ placementId: "daily_bonus" }),
    ).rejects.toThrow("invalid permit");
  });
});
