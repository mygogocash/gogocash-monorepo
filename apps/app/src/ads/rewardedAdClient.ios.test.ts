import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { trackClientEvent } from "@mobile/analytics/bus";

import {
  askTrackingAtWatch,
  createRewardedAdPlatformClient,
  type WatchTrackingDeps,
} from "./rewardedAdClient.ios";
import type { RewardedAdSdkAdapter } from "./rewardedAdClient.nativeFactory";
import { RewardedAdError } from "./rewardedAdClient.types";
import type { TrackingPromptStatus } from "./trackingPromptOnLaunch";

const tracking = vi.hoisted(() => ({
  getTrackingPermissionsAsync: vi.fn(async () => ({ status: "undetermined" })),
  requestTrackingPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
}));
vi.mock("expo-tracking-transparency", () => tracking);
vi.mock("@mobile/analytics/bus", () => ({ trackClientEvent: vi.fn() }));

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
    // The ATT calls are shared with the launch ask (#4009), which loads the
    // module; the default-ask tests below prove the client reaches it.
    expect(source).toMatch(
      /readTrackingStatus,\s*requestTrackingPrompt,[\s\S]*from "\.\/trackingPromptOnLaunch"/,
    );
    const helpers = readFileSync(resolve(here, "trackingPromptOnLaunch.ts"), "utf8");
    expect(helpers).toContain("expo-tracking-transparency");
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

  it("given the ads SDK fails to start and a later Watch tap retries it > then the tracking step runs once, not once per tap (#4009)", async () => {
    const { client, initialize, requestTracking } = setupAdapter();
    initialize.mockRejectedValueOnce(new Error("initialize failed"));

    await expect(client.configure(CONFIG)).rejects.toThrow("initialize failed");
    await client.configure(CONFIG);

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(requestTracking).toHaveBeenCalledTimes(1);
  });

  it("given the tracking step itself rejects > then a later Watch tap runs it again, so a failure is not remembered for the session", async () => {
    const { client, initialize, requestTracking } = setupAdapter();
    requestTracking.mockRejectedValueOnce(new Error("tracking step failed"));

    await expect(client.configure(CONFIG)).rejects.toThrow(
      "tracking step failed",
    );
    await client.configure(CONFIG);

    expect(requestTracking).toHaveBeenCalledTimes(2);
    expect(initialize).toHaveBeenCalledTimes(1);
  });
});

/**
 * The Watch tap that starts the ads SDK asks for App Tracking Transparency if
 * the member has not answered yet, and records the status before and after
 * (#4009). Requests stay non-personalised whatever the answer, so the event
 * only measures the opt-in rate.
 */
describe("iOS tracking answer at the Watch tap (#4009)", () => {
  function watchDeps(
    before: TrackingPromptStatus,
    after: TrackingPromptStatus = before,
  ) {
    return {
      getStatus: vi.fn(async () => before),
      requestPrompt: vi.fn(async () => after),
      recordAnswer: vi.fn(),
    } satisfies WatchTrackingDeps;
  }

  it("given the member allows tracking at the prompt > then one answer records undetermined before and granted after", async () => {
    const deps = watchDeps("undetermined", "granted");
    await askTrackingAtWatch(deps);
    expect(deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(deps.recordAnswer).toHaveBeenCalledTimes(1);
    expect(deps.recordAnswer).toHaveBeenCalledWith({
      before: "undetermined",
      after: "granted",
    });
  });

  it("given the member asks the app not to track at the prompt > then one answer records undetermined before and denied after", async () => {
    const deps = watchDeps("undetermined", "denied");
    await askTrackingAtWatch(deps);
    expect(deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(deps.recordAnswer).toHaveBeenCalledTimes(1);
    expect(deps.recordAnswer).toHaveBeenCalledWith({
      before: "undetermined",
      after: "denied",
    });
  });

  it.each(["granted", "denied"] as const)(
    "given the member already answered %s (at launch or earlier) > then there is no prompt and the answer records the same status before and after",
    async (status) => {
      const deps = watchDeps(status);
      await askTrackingAtWatch(deps);
      expect(deps.requestPrompt).not.toHaveBeenCalled();
      expect(deps.recordAnswer).toHaveBeenCalledTimes(1);
      expect(deps.recordAnswer).toHaveBeenCalledWith({
        before: status,
        after: status,
      });
    },
  );

  it("given iOS does not show the prompt > then the answer records undetermined before and after", async () => {
    const deps = watchDeps("undetermined", "undetermined");
    await askTrackingAtWatch(deps);
    expect(deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(deps.recordAnswer).toHaveBeenCalledWith({
      before: "undetermined",
      after: "undetermined",
    });
  });

  it("given the binary has no tracking module > then nothing is recorded and the ask still resolves", async () => {
    const deps = watchDeps("undetermined");
    deps.getStatus.mockRejectedValueOnce(
      new Error("Cannot find native module ExpoTrackingTransparency"),
    );
    await expect(askTrackingAtWatch(deps)).resolves.toBeUndefined();
    expect(deps.requestPrompt).not.toHaveBeenCalled();
    expect(deps.recordAnswer).not.toHaveBeenCalled();
  });

  it("given the prompt itself fails > then nothing is recorded, because the after status is not known", async () => {
    const deps = watchDeps("undetermined");
    deps.requestPrompt.mockRejectedValueOnce(new Error("prompt failed"));
    await expect(askTrackingAtWatch(deps)).resolves.toBeUndefined();
    expect(deps.recordAnswer).not.toHaveBeenCalled();
  });

  it("given recording the answer throws > then the ask still resolves, so the ads SDK still starts", async () => {
    const deps = watchDeps("undetermined", "granted");
    deps.recordAnswer.mockImplementationOnce(() => {
      throw new Error("analytics down");
    });
    await expect(askTrackingAtWatch(deps)).resolves.toBeUndefined();
  });
});

describe("iOS rewarded-ad client > default tracking ask (#4009)", () => {
  beforeEach(() => {
    vi.mocked(trackClientEvent).mockReset();
    tracking.getTrackingPermissionsAsync.mockReset();
    tracking.getTrackingPermissionsAsync.mockResolvedValue({
      status: "undetermined",
    });
    tracking.requestTrackingPermissionsAsync.mockReset();
    tracking.requestTrackingPermissionsAsync.mockResolvedValue({
      status: "granted",
    });
  });

  function setupDefaultClient() {
    const order: string[] = [];
    const initialize = vi.fn(async () => {
      order.push("init");
    });
    const adapter: RewardedAdSdkAdapter = {
      initialize,
      createSession: vi.fn(() => ({
        load: vi.fn(async () => undefined),
        show: vi.fn(async () => "earned" as const),
      })),
    };
    const loadSdk = vi.fn(async () => adapter);
    vi.mocked(trackClientEvent).mockImplementation((event) => {
      order.push(event);
    });
    return {
      client: createRewardedAdPlatformClient(loadSdk),
      initialize,
      loadSdk,
      order,
    };
  }

  it("given a first Watch tap with tracking undetermined > then it prompts, sends one rewarded_ad_tracking_answer with both statuses, and only then starts the ads SDK", async () => {
    tracking.getTrackingPermissionsAsync.mockResolvedValueOnce({
      status: "undetermined",
    });
    tracking.requestTrackingPermissionsAsync.mockResolvedValueOnce({
      status: "denied",
    });
    const { client, order } = setupDefaultClient();

    await client.configure(CONFIG);

    expect(tracking.requestTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(trackClientEvent).toHaveBeenCalledTimes(1);
    expect(trackClientEvent).toHaveBeenCalledWith("rewarded_ad_tracking_answer", {
      status_before: "undetermined",
      status_after: "denied",
    });
    expect(order).toEqual(["rewarded_ad_tracking_answer", "init"]);
  });

  it("given tracking was already allowed > then there is no prompt and the answer says granted before and after", async () => {
    tracking.getTrackingPermissionsAsync.mockResolvedValueOnce({
      status: "granted",
    });
    const { client } = setupDefaultClient();

    await client.configure(CONFIG);

    expect(tracking.requestTrackingPermissionsAsync).not.toHaveBeenCalled();
    expect(trackClientEvent).toHaveBeenCalledWith("rewarded_ad_tracking_answer", {
      status_before: "granted",
      status_after: "granted",
    });
  });

  it("given a later Watch tap in the same session > then neither the ask nor the answer repeats", async () => {
    tracking.getTrackingPermissionsAsync.mockResolvedValue({ status: "denied" });
    const { client, initialize } = setupDefaultClient();

    await client.configure(CONFIG);
    await client.configure(CONFIG);

    expect(tracking.getTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(trackClientEvent).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
  });

  it("given the ads SDK fails to start once and the next Watch tap retries it > then the answer is still sent once in the session", async () => {
    tracking.getTrackingPermissionsAsync.mockResolvedValue({ status: "denied" });
    const { client, initialize } = setupDefaultClient();
    initialize.mockRejectedValueOnce(new Error("initialize failed"));

    await expect(client.configure(CONFIG)).rejects.toThrow("initialize failed");
    await client.configure(CONFIG);

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(tracking.getTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(trackClientEvent).toHaveBeenCalledTimes(1);
    expect(trackClientEvent).toHaveBeenCalledWith("rewarded_ad_tracking_answer", {
      status_before: "denied",
      status_after: "denied",
    });
  });

  it("given the binary has no ads module > then three Watch taps send one answer, not three", async () => {
    tracking.getTrackingPermissionsAsync.mockResolvedValue({ status: "granted" });
    const { client, loadSdk } = setupDefaultClient();
    loadSdk.mockRejectedValue(
      new Error("Cannot find native module RNGoogleMobileAdsModule"),
    );

    for (let tap = 0; tap < 3; tap += 1) {
      await expect(client.configure(CONFIG)).rejects.toThrow(
        "RNGoogleMobileAdsModule",
      );
    }

    expect(loadSdk).toHaveBeenCalledTimes(3);
    expect(trackClientEvent).toHaveBeenCalledTimes(1);
  });
});
