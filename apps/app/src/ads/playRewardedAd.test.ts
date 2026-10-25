import { describe, expect, it, vi } from "vitest";

import { playRewardedAd } from "./playRewardedAd";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";

function client(
  overrides?: Partial<RewardedAdPlatformClient>,
): RewardedAdPlatformClient {
  return {
    supportsRewardedAd: true,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(async () => ({
      outcome: "rewarded" as const,
      grantId: "permit-1",
    })),
    ...overrides,
  };
}

describe("playRewardedAd", () => {
  it("mints only when server status shows a new grant, not the client outcome", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: new Date().toISOString(),
        dailyCap: 5,
      })),
    };
    const platform = client();
    await expect(
      playRewardedAd({
        api,
        client: platform,
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: true,
      remainingToday: 4,
      permitId: "permit-1",
    });
    expect(api.requestPermit).toHaveBeenCalledWith({
      placementId: "daily_bonus",
    });
    expect(platform.load).toHaveBeenCalledWith({ permitId: "permit-1" });
    expect(platform.show).toHaveBeenCalledWith({
      expectedUserId: "user-1",
      placementId: "daily_bonus",
      permitId: "permit-1",
    });
  });

  it("treats a client rewarded outcome without a server grant as reconciliation pending", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
      })),
    };
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: false,
      reason: "reconciliation_pending",
      permitId: "permit-1",
    });
  });

  it("does not claim a mint when the user dismissed early", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
      })),
    };
    await expect(
      playRewardedAd({
        api,
        client: client({
          show: vi.fn(async () => ({
            outcome: "dismissed_early" as const,
          })),
        }),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: false,
      reason: "dismissed_early",
      permitId: "permit-1",
    });
  });

  it("asks for a double_reward permit naming the grant, and shows the ad on that placement", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-9",
        remainingToday: 2,
        expiresAt: "2026-10-24T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 2,
        lastGrantAt: new Date().toISOString(),
        dailyCap: 5,
      })),
    };
    const platform = client();
    const grant = { source: "daily_checkin" as const };
    await expect(
      playRewardedAd({
        api,
        client: platform,
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        placementId: "double_reward",
        grant,
      }),
    ).resolves.toMatchObject({ minted: true, permitId: "permit-9" });
    expect(api.requestPermit).toHaveBeenCalledWith({ placementId: "double_reward", grant });
    expect(platform.show).toHaveBeenCalledWith(expect.objectContaining({ placementId: "double_reward" }));
  });
});
