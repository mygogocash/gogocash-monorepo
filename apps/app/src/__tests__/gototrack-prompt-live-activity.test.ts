import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(async () => undefined) },
}));

// Phase B telemetry — coordinator imports gototrack/telemetry (analytics
// bus → expo-constants). Stub to keep this test node-only.
vi.mock("@mobile/gototrack/telemetry", () => ({
  trackGoGoTrackPromptShown: vi.fn(),
  trackGoGoTrackPromptAccepted: vi.fn(),
  trackGoGoTrackActivationStarted: vi.fn(),
  trackGoGoTrackActivationCompleted: vi.fn(),
  trackGoGoTrackDeeplinkOpened: vi.fn(),
}));

import {
  bindLiveActivityLoader,
  payloadToLiveActivity,
  resetLiveActivityLoaderForTests,
  syncLiveActivityWithPromptState,
} from "@mobile/gototrack/promptLiveActivityBridge";
import {
  configureGoGoTrackPromptCoordinator,
  getGoGoTrackPromptCoordinator,
  getGoGoTrackPromptCoordinatorAccountScope,
  resetGoGoTrackPromptCoordinatorForTests,
  syncGoGoTrackPromptCoordinatorAccountScope,
} from "@mobile/gototrack/promptCoordinatorInstance";

const samplePayload = {
  packageName: "com.shopee.th",
  detectionEventId: "det-1",
  merchantId: "shopee",
  merchantName: "Shopee",
  offerId: 101,
  networkMerchantId: 201,
};

describe("GoGoTrack Live Activity bridge", () => {
  beforeEach(() => {
    resetLiveActivityLoaderForTests();
    resetGoGoTrackPromptCoordinatorForTests();
  });

  it("payloadToLiveActivity > given coordinator payload > then maps merchant fields", () => {
    expect(payloadToLiveActivity(samplePayload)).toEqual({
      merchantName: "Shopee",
      merchantId: "shopee",
      detectionEventId: "det-1",
      offerId: 101,
      networkMerchantId: 201,
      packageName: "com.shopee.th",
    });
  });

  it("syncLiveActivityWithPromptState > given active prompt > then starts Live Activity", () => {
    const module = {
      startActivationPrompt: vi.fn(async () => undefined),
      endActivationPrompt: vi.fn(async () => undefined),
      updateActivationPrompt: vi.fn(async () => undefined),
    };

    syncLiveActivityWithPromptState(
      { nativePromptActive: true, activePayload: samplePayload },
      module,
    );

    expect(module.startActivationPrompt).toHaveBeenCalledWith(
      payloadToLiveActivity(samplePayload),
    );
    expect(module.endActivationPrompt).not.toHaveBeenCalled();
  });

  it("syncLiveActivityWithPromptState > given inactive prompt > then ends Live Activity", () => {
    const module = {
      startActivationPrompt: vi.fn(async () => undefined),
      endActivationPrompt: vi.fn(async () => undefined),
      updateActivationPrompt: vi.fn(async () => undefined),
    };

    syncLiveActivityWithPromptState(
      { nativePromptActive: false, activePayload: null },
      module,
    );

    expect(module.endActivationPrompt).toHaveBeenCalledOnce();
    expect(module.startActivationPrompt).not.toHaveBeenCalled();
  });

  it("configureGoGoTrackPromptCoordinator > given show/dismiss > then syncs bound Live Activity module", () => {
    const module = {
      startActivationPrompt: vi.fn(async () => undefined),
      endActivationPrompt: vi.fn(async () => undefined),
      updateActivationPrompt: vi.fn(async () => undefined),
    };
    bindLiveActivityLoader(() => module);

    const coordinator = configureGoGoTrackPromptCoordinator({
      activate: vi.fn(),
    });

    coordinator.showNativePrompt(samplePayload);
    expect(module.startActivationPrompt).toHaveBeenCalledOnce();

    coordinator.dismissFromNative(samplePayload);
    expect(module.endActivationPrompt).toHaveBeenCalledOnce();
  });

  it("account scope replacement > invalidates A payload and prevents a retained A coordinator from activating under B", async () => {
    const activateA = vi.fn(async () => ({
      activationEventId: "activation-a",
      deeplink: "https://track.example/account-a",
    }));
    const activateB = vi.fn(async () => ({
      activationEventId: "activation-b",
      deeplink: "https://track.example/account-b",
    }));
    const coordinatorA = configureGoGoTrackPromptCoordinator(
      { activate: activateA },
      "account-a",
    );
    coordinatorA.showNativePrompt(samplePayload);

    syncGoGoTrackPromptCoordinatorAccountScope("account-b");
    const coordinatorB = configureGoGoTrackPromptCoordinator(
      { activate: activateB },
      "account-b",
    );

    expect(getGoGoTrackPromptCoordinator()).toBe(coordinatorB);
    expect(getGoGoTrackPromptCoordinatorAccountScope()).toBe("account-b");
    expect(coordinatorB.getState()).toEqual({
      activePayload: null,
      nativePromptActive: false,
    });
    await expect(
      coordinatorA.activateFromNative(samplePayload),
    ).resolves.toMatchObject({
      status: "failed",
      error: expect.objectContaining({ code: "SESSION_CHANGED" }),
    });
    expect(activateA).not.toHaveBeenCalled();
    expect(activateB).not.toHaveBeenCalled();
  });
});
