import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createRewardedAdPlatformClient } from "./rewardedAdClient.web";
import { RewardedAdError } from "./rewardedAdClient.types";

describe("web rewarded-ad client", () => {
  it("reports rewarded ads as unsupported", () => {
    const client = createRewardedAdPlatformClient();
    expect(client.supportsRewardedAd).toBe(false);
  });

  it("points the Watch ads slot to the app stores (web option A, 11 Dec 2026)", () => {
    expect(createRewardedAdPlatformClient().storeAppOnly).toBe(true);
  });

  it("rejects configure, load, and show with unsupported_platform", async () => {
    const client = createRewardedAdPlatformClient();
    const config = {
      adUnitId: "ca-app-pub-test/1",
      nonPersonalised: true,
      userId: "user-1",
    };
    await expect(client.configure(config)).rejects.toBeInstanceOf(
      RewardedAdError,
    );
    await expect(client.configure(config)).rejects.toMatchObject({
      code: "unsupported_platform",
    });
    await expect(client.load({ permitId: "permit-1" })).rejects.toMatchObject({
      code: "unsupported_platform",
    });
    await expect(
      client.show({
        expectedUserId: "user-1",
        placementId: "daily_bonus",
        permitId: "permit-1",
      }),
    ).rejects.toMatchObject({ code: "unsupported_platform" });
  });

  it("never references react-native-google-mobile-ads, so the web bundle stays clean", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const webSource = readFileSync(
      resolve(here, "rewardedAdClient.web.ts"),
      "utf8",
    );
    const facadeSource = readFileSync(
      resolve(here, "rewardedAdClient.ts"),
      "utf8",
    );
    expect(webSource).not.toContain("react-native-google-mobile-ads");
    expect(facadeSource).not.toContain("react-native-google-mobile-ads");
    expect(facadeSource).toContain("./rewardedAdClient.web");
  });
});
