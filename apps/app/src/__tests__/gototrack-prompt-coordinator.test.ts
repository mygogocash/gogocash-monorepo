import { describe, expect, it, vi } from "vitest";

// Phase B telemetry — coordinator now imports gototrack/telemetry which
// pulls expo-constants transitively through the analytics bus. Stub it
// out for these node-only unit tests; behavior is covered separately.
vi.mock("@mobile/gototrack/telemetry", () => ({
  trackGoGoTrackPromptShown: vi.fn(),
  trackGoGoTrackPromptAccepted: vi.fn(),
  trackGoGoTrackActivationStarted: vi.fn(),
  trackGoGoTrackActivationCompleted: vi.fn(),
  trackGoGoTrackDeeplinkOpened: vi.fn(),
}));

import { createGoGoTrackPromptCoordinator } from "@mobile/gototrack/promptCoordinator";
import { trackGoGoTrackActivationCompleted } from "@mobile/gototrack/telemetry";

const samplePayload = {
  packageName: "com.shopee.th",
  detectionEventId: "det-1",
  merchantId: "shopee",
  merchantName: "Shopee",
  offerId: 101,
  networkMerchantId: 201,
};

describe("GoGoTrackPromptCoordinator", () => {
  it("activateFromNative > given match payload > then calls activate once and opens deeplink", async () => {
    // F8 — coordinator returns a discriminated `{ status }` result, never
    // bare null. Consumers (banner CTA, telemetry) must be able to tell
    // "we skipped this prompt" apart from "the mint failed" apart from
    // "the mint succeeded, here's the deeplink".
    const activate = vi.fn(async () => ({
      activationEventId: "act-1",
      deeplink: "https://track.gogocash.co/shopee",
    }));
    const openUrl = vi.fn(async () => undefined);
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate },
      openUrl,
    });

    coordinator.showNativePrompt(samplePayload);

    await expect(coordinator.activateFromNative(samplePayload)).resolves.toEqual({
      status: "ok",
      deeplink: "https://track.gogocash.co/shopee",
      activationEventId: "act-1",
    });

    expect(activate).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledWith({
      detectionEventId: "det-1",
      merchantId: "shopee",
      offerId: 101,
      networkMerchantId: 201,
      source: "gototrack_background_prompt",
    });
    expect(openUrl).toHaveBeenCalledWith("https://track.gogocash.co/shopee");
    expect(trackGoGoTrackActivationCompleted).toHaveBeenCalledWith({
      merchantId: "shopee",
      activationEventId: "act-1",
      offerId: 101,
      networkMerchantId: 201,
      source: "gototrack_background_prompt",
      merchantName: "Shopee",
    });
    expect(
      vi.mocked(trackGoGoTrackActivationCompleted).mock.invocationCallOrder[0],
    ).toBeLessThan(openUrl.mock.invocationCallOrder[0]);
    expect(coordinator.getState().nativePromptActive).toBe(false);
  });

  it("dismissFromNative > then does not activate", async () => {
    const activate = vi.fn();
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate },
    });

    coordinator.showNativePrompt(samplePayload);
    coordinator.dismissFromNative(samplePayload);

    await expect(coordinator.activateFromNative(samplePayload)).resolves.toEqual({
      status: "skipped",
      reason: "dismissed",
    });
    expect(activate).not.toHaveBeenCalled();
    expect(coordinator.getState().nativePromptActive).toBe(false);
  });

  it("activateFromNative > given activate throws > then returns status: failed with error preserved", async () => {
    // F8 — mint failures used to surface as `null` and the caller couldn't
    // tell "user dismissed" apart from "server returned 502". Now the
    // failure carries the error so telemetry + retry logic can decide.
    const mintError = new Error("gototrack upstream unavailable");
    const activate = vi.fn(async () => {
      throw mintError;
    });
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate },
    });

    coordinator.showNativePrompt(samplePayload);
    const result = await coordinator.activateFromNative(samplePayload);

    expect(result).toEqual({
      status: "failed",
      error: mintError,
    });
    expect(activate).toHaveBeenCalledOnce();
  });

  it("showNativePrompt > given cooldown window > then suppresses duplicate prompts", () => {
    let nowMs = 0;
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate: vi.fn() },
      cooldownMs: 5 * 60 * 1000,
      now: () => new Date(nowMs),
    });

    expect(coordinator.showNativePrompt(samplePayload)).toBe(true);
    expect(coordinator.getState().nativePromptActive).toBe(true);

    nowMs = 60_000;
    expect(coordinator.showNativePrompt(samplePayload)).toBe(false);

    nowMs = 5 * 60 * 1000;
    expect(coordinator.showNativePrompt(samplePayload)).toBe(true);
  });

  it("activateFromNative > given cooldown suppressed showNativePrompt > then still activates from payload", async () => {
    let nowMs = 0;
    const activate = vi.fn(async () => ({
      activationEventId: "act-2",
      deeplink: "https://track.gogocash.co/shopee",
    }));
    const openUrl = vi.fn(async () => undefined);
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate },
      cooldownMs: 5 * 60 * 1000,
      now: () => new Date(nowMs),
      openUrl,
    });

    expect(coordinator.showNativePrompt(samplePayload)).toBe(true);
    await coordinator.activateFromNative(samplePayload);
    expect(coordinator.getState().nativePromptActive).toBe(false);

    // F2 — cooldown key is `packageName:merchantId` (NOT
    // `packageName:detectionEventId`). A second detection event for the
    // same merchant on the same package must land inside the cooldown, so
    // the same-key debounce actually protects the user.
    nowMs = 60_000;
    expect(
      coordinator.showNativePrompt({
        ...samplePayload,
        detectionEventId: "det-2-same-merchant",
      }),
    ).toBe(false);
    expect(coordinator.getState().nativePromptActive).toBe(false);

    await expect(coordinator.activateFromNative(samplePayload)).resolves.toEqual({
      status: "ok",
      deeplink: "https://track.gogocash.co/shopee",
      activationEventId: "act-2",
    });

    expect(activate).toHaveBeenCalledTimes(2);
    expect(openUrl).toHaveBeenCalledTimes(2);
  });

  it("shouldSuppressBanner > given active native prompt > then hides hub banner for same match", () => {
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate: vi.fn() },
    });

    coordinator.showNativePrompt(samplePayload);

    // F2 — banner suppression uses the same `packageName:merchantId`
    // shape so hub banner de-dupe agrees with the native cooldown.
    expect(
      coordinator.shouldSuppressBanner("com.shopee.th:shopee"),
    ).toBe(true);
    expect(coordinator.shouldSuppressBanner("com.lazada.android:other")).toBe(true);
    expect(coordinator.shouldSuppressBanner(null)).toBe(true);
  });

  it("subscribe > given showNativePrompt or dismissFromNative > then notifies listeners", () => {
    const listener = vi.fn();
    const coordinator = createGoGoTrackPromptCoordinator({
      api: { activate: vi.fn() },
    });

    const unsubscribe = coordinator.subscribe(listener);
    coordinator.showNativePrompt(samplePayload);
    expect(listener).toHaveBeenCalledTimes(1);

    coordinator.dismissFromNative(samplePayload);
    expect(listener).toHaveBeenCalledTimes(2);

    listener.mockClear();
    unsubscribe();
    coordinator.showNativePrompt(samplePayload);
    expect(listener).not.toHaveBeenCalled();
  });
});
