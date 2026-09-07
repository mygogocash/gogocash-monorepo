import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { createRewardedAdPlatformClient } from "./rewardedAdClient.ios";
import type { RewardedAdSdkAdapter } from "./rewardedAdClient.nativeFactory";
import { RewardedAdError } from "./rewardedAdClient.types";

const CONFIG = {
  adUnitId: "ca-app-pub-test/rewarded",
  nonPersonalised: true,
  userId: "64b000000000000000000001",
};

const GUARD = {
  expectedUserId: CONFIG.userId,
  placementId: "daily_bonus",
  permitId: "permit-1",
};

function setupAdapter(showResult: "earned" | "dismissed" = "earned") {
  const session = {
    load: vi.fn(async () => undefined),
    show: vi.fn(async () => showResult),
  };
  const initialize = vi.fn(async () => undefined);
  const adapter: RewardedAdSdkAdapter = {
    initialize,
    createSession: vi.fn(() => session),
  };
  const requestTracking = vi.fn(async () => undefined);
  return {
    adapter,
    client: createRewardedAdPlatformClient(async () => adapter, requestTracking),
    initialize,
    requestTracking,
    session,
  };
}

describe("iOS rewarded-ad client", () => {
  it("loads the AdMob package and ATT from the iOS client", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(resolve(here, "rewardedAdClient.ios.ts"), "utf8");
    expect(source).toContain("react-native-google-mobile-ads");
    expect(source).toContain("expo-tracking-transparency");
  });

  it("reports rewarded ads as supported", () => {
    const { client } = setupAdapter();
    expect(client.supportsRewardedAd).toBe(true);
  });

  it("requests ATT before initializing the ads SDK", async () => {
    const { client, initialize, requestTracking } = setupAdapter("earned");
    const order: string[] = [];
    requestTracking.mockImplementation(async () => {
      order.push("att");
    });
    initialize.mockImplementation(async () => {
      order.push("init");
    });
    await client.configure(CONFIG);
    expect(order).toEqual(["att", "init"]);
    await client.load({ permitId: GUARD.permitId });
    await expect(client.show(GUARD)).resolves.toEqual({
      outcome: "rewarded",
      grantId: "permit-1",
    });
  });

  it("maps an early close to dismissed_early", async () => {
    const { client } = setupAdapter("dismissed");
    await client.configure(CONFIG);
    await client.load({ permitId: GUARD.permitId });
    await expect(client.show(GUARD)).resolves.toEqual({
      outcome: "dismissed_early",
    });
  });

  it("maps a load miss to no_fill", async () => {
    const { client, session } = setupAdapter();
    session.load.mockRejectedValueOnce(
      new RewardedAdError("no_fill", "No ad returned."),
    );
    await client.configure(CONFIG);
    await expect(client.load({ permitId: GUARD.permitId })).rejects.toMatchObject({
      code: "no_fill",
    });
  });
});
