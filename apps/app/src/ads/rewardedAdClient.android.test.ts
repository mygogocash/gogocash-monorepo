import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  createRewardedAdPlatformClient,
  type RewardedAdSdkAdapter,
} from "./rewardedAdClient.android";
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
  const adapter: RewardedAdSdkAdapter = {
    initialize: vi.fn(async () => undefined),
    createSession: vi.fn(() => session),
  };
  return {
    adapter,
    client: createRewardedAdPlatformClient(async () => adapter),
    session,
  };
}

describe("Android rewarded-ad client", () => {
  it("does not import the AdMob package until Play Contains ads is Yes", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(
      resolve(here, "rewardedAdClient.android.ts"),
      "utf8",
    );
    expect(source).not.toContain("react-native-google-mobile-ads");
  });

  it("reports rewarded ads as supported", () => {
    const { client } = setupAdapter();
    expect(client.supportsRewardedAd).toBe(true);
  });

  it("refuses the default loader until the AdMob SDK is installed", async () => {
    const client = createRewardedAdPlatformClient();
    await expect(client.configure(CONFIG)).rejects.toMatchObject({
      code: "not_configured",
    });
  });

  it("returns rewarded as a grant hint after a completed show", async () => {
    const { client, adapter } = setupAdapter("earned");
    await client.configure(CONFIG);
    await client.load();
    await expect(client.show(GUARD)).resolves.toEqual({
      outcome: "rewarded",
      grantId: "permit-1",
    });
    expect(adapter.initialize).toHaveBeenCalledWith({ nonPersonalised: true });
  });

  it("maps an early close to dismissed_early", async () => {
    const { client } = setupAdapter("dismissed");
    await client.configure(CONFIG);
    await client.load();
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
    await expect(client.load()).rejects.toMatchObject({ code: "no_fill" });
  });

  it("maps an unknown load error to load_failed", async () => {
    const { client, session } = setupAdapter();
    session.load.mockRejectedValueOnce(new Error("network"));
    await client.configure(CONFIG);
    await expect(client.load()).rejects.toMatchObject({ code: "load_failed" });
  });

  it("rejects a concurrent show", async () => {
    const { client, session } = setupAdapter();
    session.show.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve("earned"), 30)),
    );
    await client.configure(CONFIG);
    await client.load();
    const first = client.show(GUARD);
    await expect(client.show(GUARD)).rejects.toMatchObject({
      code: "operation_in_progress",
    });
    await first;
  });
});
