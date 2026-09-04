import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  createGoogleMobileAdsAdapter,
  type GoogleMobileAdsSdk,
} from "./rewardedAdGoogleAdapter";
import { RewardedAdError } from "./rewardedAdClient.types";

type Listener = (...args: unknown[]) => void;

function createSdk() {
  const listeners = new Map<string, Listener[]>();
  const session = {
    addAdEventListener: vi.fn((event: string, cb: Listener) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((listener) => listener !== cb),
        );
      };
    }),
    load: vi.fn(() => undefined),
    show: vi.fn(async () => undefined),
  };
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };
  const sdk = {
    default: vi.fn(() => ({
      initialize: vi.fn(async () => undefined),
      setRequestConfiguration: vi.fn(async () => undefined),
    })),
    MaxAdContentRating: { MA: "MA" },
    RewardedAd: {
      createForAdRequest: vi.fn(() => session),
    },
    RewardedAdEventType: {
      LOADED: "rewarded_loaded",
      EARNED_REWARD: "rewarded_earned_reward",
    },
    AdEventType: { CLOSED: "closed", ERROR: "error" },
  };
  return { emit, sdk, session };
}

describe("Android Google Mobile Ads adapter", () => {
  it("has no .android.ts shim Metro would resolve to itself", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    expect(existsSync(resolve(here, "rewardedAdGoogleAdapter.ts"))).toBe(true);
    expect(existsSync(resolve(here, "rewardedAdGoogleAdapter.android.ts"))).toBe(
      false,
    );
  });

  it("initializes 18+ non-child-directed request config before initialize", async () => {
    const { sdk } = createSdk();
    const mobileAds = {
      initialize: vi.fn(async () => undefined),
      setRequestConfiguration: vi.fn(async () => undefined),
    };
    sdk.default.mockReturnValue(mobileAds);
    const adapter = createGoogleMobileAdsAdapter(
      sdk as unknown as GoogleMobileAdsSdk,
    );
    await adapter.initialize({ nonPersonalised: true });
    expect(mobileAds.setRequestConfiguration).toHaveBeenCalledWith({
      maxAdContentRating: "MA",
      tagForChildDirectedTreatment: false,
      tagForUnderAgeOfConsent: false,
    });
    expect(mobileAds.initialize).toHaveBeenCalledOnce();
    expect(mobileAds.setRequestConfiguration.mock.invocationCallOrder[0]).toBeLessThan(
      mobileAds.initialize.mock.invocationCallOrder[0],
    );
  });

  it("puts the permit id in SSV customData and requests non-personalised ads", async () => {
    const { emit, sdk, session } = createSdk();
    const adapter = createGoogleMobileAdsAdapter(
      sdk as unknown as GoogleMobileAdsSdk,
    );
    await adapter.initialize({ nonPersonalised: true });
    const rewarded = adapter.createSession({
      adUnitId: "ca-app-pub-test/rewarded",
      userId: "user-1",
      permitId: "permit-1",
      nonPersonalised: false,
    });
    expect(sdk.RewardedAd.createForAdRequest).toHaveBeenCalledWith(
      "ca-app-pub-test/rewarded",
      {
        requestNonPersonalizedAdsOnly: true,
        serverSideVerificationOptions: {
          userId: "user-1",
          customData: "permit-1",
        },
      },
    );
    const loaded = rewarded.load();
    emit("rewarded_loaded");
    await loaded;
    const shown = rewarded.show();
    emit("rewarded_earned_reward");
    emit("closed");
    await expect(shown).resolves.toBe("earned");
    expect(session.show).toHaveBeenCalledOnce();
  });

  it("maps a close without a reward to dismissed", async () => {
    const { emit, sdk } = createSdk();
    const adapter = createGoogleMobileAdsAdapter(
      sdk as unknown as GoogleMobileAdsSdk,
    );
    await adapter.initialize({ nonPersonalised: true });
    const rewarded = adapter.createSession({
      adUnitId: "ca-app-pub-test/rewarded",
      userId: "user-1",
      permitId: "permit-1",
      nonPersonalised: true,
    });
    const loaded = rewarded.load();
    emit("rewarded_loaded");
    await loaded;
    const shown = rewarded.show();
    emit("closed");
    await expect(shown).resolves.toBe("dismissed");
  });

  it("ignores a late error after the ad has already loaded", async () => {
    const { emit, sdk } = createSdk();
    const adapter = createGoogleMobileAdsAdapter(
      sdk as unknown as GoogleMobileAdsSdk,
    );
    await adapter.initialize({ nonPersonalised: true });
    const rewarded = adapter.createSession({
      adUnitId: "ca-app-pub-test/rewarded",
      userId: "user-1",
      permitId: "permit-1",
      nonPersonalised: true,
    });
    const loaded = rewarded.load();
    emit("rewarded_loaded");
    emit("error", { code: 3, message: "No fill." });
    await expect(loaded).resolves.toBeUndefined();
  });

  it("maps a no-fill error to no_fill", async () => {
    const { emit, sdk } = createSdk();
    const adapter = createGoogleMobileAdsAdapter(
      sdk as unknown as GoogleMobileAdsSdk,
    );
    await adapter.initialize({ nonPersonalised: true });
    const rewarded = adapter.createSession({
      adUnitId: "ca-app-pub-test/rewarded",
      userId: "user-1",
      permitId: "permit-1",
      nonPersonalised: true,
    });
    const loaded = rewarded.load();
    emit("error", {
      code: "googleMobileAds/error-code-no-fill",
      message:
        "[googleMobileAds/error-code-no-fill] The ad request was successful, but no ad was returned.",
    });
    await expect(loaded).rejects.toBeInstanceOf(RewardedAdError);
    await expect(loaded).rejects.toMatchObject({ code: "no_fill" });
  });
});
