import { describe, expect, it, vi } from "vitest";

import {
  REWARDED_ADS_DAILY_BONUS_PLACEMENT,
  REWARDED_ADS_DOUBLE_REWARD_PLACEMENT,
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

  it("reads what one ad pays and the member's ad points so far", async () => {
    const get = vi.fn(async () => ({
      remainingToday: 4,
      lastGrantAt: null,
      dailyCap: 5,
      pointsPerAd: 10,
      earnedPoints: 30,
    }));
    const api = createRewardedAdsApi({ get } as unknown as RewardedAdsBaseClient);
    await expect(api.getStatus()).resolves.toEqual({
      remainingToday: 4,
      lastGrantAt: null,
      dailyCap: 5,
      pointsPerAd: 10,
      earnedPoints: 30,
    });
  });

  it("drops a malformed or missing amount or total, never as an error", async () => {
    for (const [pointsPerAd, earnedPoints] of [
      [0, -1],
      [1.5, 2.5],
      ["10", "30"],
      [null, null],
      [Number.NaN, Number.POSITIVE_INFINITY],
    ]) {
      const get = vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
        pointsPerAd,
        earnedPoints,
      }));
      const api = createRewardedAdsApi({ get } as unknown as RewardedAdsBaseClient);
      await expect(api.getStatus()).resolves.toEqual({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
      });
    }
  });

  it("keeps a total of zero (a member who has not watched yet)", async () => {
    const get = vi.fn(async () => ({
      remainingToday: 5,
      lastGrantAt: null,
      dailyCap: 5,
      pointsPerAd: 10,
      earnedPoints: 0,
    }));
    const api = createRewardedAdsApi({ get } as unknown as RewardedAdsBaseClient);
    await expect(api.getStatus()).resolves.toMatchObject({ earnedPoints: 0 });
  });

  it("names the reward to double in a double_reward permit", async () => {
    const post = vi.fn(async () => ({
      permitId: "permit-2",
      remainingToday: 3,
      expiresAt: "2026-10-24T10:15:00.000Z",
      rewardPoints: 30,
    }));
    const api = createRewardedAdsApi({ get: vi.fn(), post } as unknown as RewardedAdsBaseClient);
    const grant = { source: "quest_task" as const, questId: "65c000000000000000000003", taskKey: "task_alpha" };
    await api.requestPermit({ placementId: REWARDED_ADS_DOUBLE_REWARD_PLACEMENT, grant });
    expect(post).toHaveBeenCalledWith(REWARDED_ADS_PERMIT_PATH, { placementId: "double_reward", grant });
  });

  it("reads today's double offers and drops any malformed one", async () => {
    const get = vi.fn(async () => ({
      remainingToday: 3,
      lastGrantAt: null,
      dailyCap: 5,
      double: {
        maxPoints: 50,
        offers: [
          { source: "daily_checkin", points: 20 },
          { source: "quest_task", questId: "65c000000000000000000003", taskKey: "task_alpha", points: 30 },
          { source: "quest_task", questId: "65c000000000000000000003", points: 30 },
          { source: "referral", points: 10 },
          { source: "daily_checkin", points: 0 },
          { source: "daily_checkin", points: 80 },
        ],
      },
    }));
    const api = createRewardedAdsApi({ get, post: vi.fn() } as unknown as RewardedAdsBaseClient);
    await expect(api.getStatus()).resolves.toEqual({
      remainingToday: 3,
      lastGrantAt: null,
      dailyCap: 5,
      double: {
        maxPoints: 50,
        offers: [
          { source: "daily_checkin", points: 20 },
          { source: "quest_task", questId: "65c000000000000000000003", taskKey: "task_alpha", points: 30 },
        ],
      },
    });
  });

  it("treats a missing or malformed double block as no offers, never as an error", async () => {
    for (const double of [null, undefined, "x", { maxPoints: 0, offers: [] }, { maxPoints: 50 }]) {
      const api = createRewardedAdsApi({
        get: vi.fn(async () => ({ remainingToday: 1, lastGrantAt: null, dailyCap: 5, double })),
        post: vi.fn(),
      } as unknown as RewardedAdsBaseClient);
      const status = await api.getStatus();
      expect(status.double).toBeUndefined();
      expect(status.remainingToday).toBe(1);
    }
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
