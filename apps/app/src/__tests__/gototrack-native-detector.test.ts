import { describe, expect, it, vi } from "vitest";

import {
  createNativeAndroidDetector,
  type GototrackNativeModule,
} from "@mobile/gototrack/nativeDetector";

function createNative(
  overrides: Partial<GototrackNativeModule> = {},
): GototrackNativeModule {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => true),
    openUsageAccessSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => "com.shopee.th"),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("GoGoTrack native Android detector adapter", () => {
  it("delegation > given native module > then forwards usage-access + foreground calls", async () => {
    const native = createNative();
    const detector = createNativeAndroidDetector(native);

    expect(detector.isAndroidSupported()).toBe(true);
    await expect(detector.hasUsageAccessPermission()).resolves.toBe(true);
    await expect(detector.getCurrentForegroundPackage()).resolves.toBe("com.shopee.th");

    await detector.openUsageAccessSettings();
    expect(native.openUsageAccessSettings).toHaveBeenCalledOnce();
    await detector.startDetection();
    expect(native.startDetection).toHaveBeenCalledOnce();
    await detector.stopDetection();
    expect(native.stopDetection).toHaveBeenCalledOnce();
  });

  it("deferred signals > given UsageStats-only MVP > then notification listener is a safe no-op", async () => {
    const detector = createNativeAndroidDetector(createNative());

    await expect(detector.hasNotificationListenerPermission()).resolves.toBe(false);
    await expect(detector.openNotificationListenerSettings()).resolves.toBeUndefined();
  });

  it("notifications permission > given the native bridge > then check, ask and open settings are forwarded", async () => {
    // The "Remind me with a notification" switch reads and asks for the
    // permission through these (GototrackDetectorModule.kt F3 functions).
    const hasNotificationPermission = vi.fn(async () => false);
    const requestNotificationPermission = vi.fn(async () => true);
    const openNotificationSettings = vi.fn(async () => undefined);
    const detector = createNativeAndroidDetector(
      createNative({
        hasNotificationPermission,
        openNotificationSettings,
        requestNotificationPermission,
      }),
    );

    await expect(detector.hasNotificationPermission?.()).resolves.toBe(false);
    await expect(detector.requestNotificationPermission?.()).resolves.toBe(true);
    await detector.openNotificationSettings?.();
    expect(hasNotificationPermission).toHaveBeenCalledOnce();
    expect(requestNotificationPermission).toHaveBeenCalledOnce();
    expect(openNotificationSettings).toHaveBeenCalledOnce();
  });

  it("notifications permission > given a native build without it > then the detector leaves it out (unknown)", () => {
    const detector = createNativeAndroidDetector(createNative());

    expect(detector.hasNotificationPermission).toBeUndefined();
    expect(detector.requestNotificationPermission).toBeUndefined();
    expect(detector.openNotificationSettings).toBeUndefined();
  });

  it("prompt dismissal > given native bridge > then forwards, and resolves when the bridge omits it", async () => {
    // #2379 — the /gototrack/activate route clears the served prompt on
    // arrival through this bridge.
    const dismissPromptNotification = vi.fn(async () => undefined);
    const detector = createNativeAndroidDetector(
      createNative({ dismissPromptNotification }),
    );
    await expect(detector.dismissPromptNotification?.()).resolves.toBeUndefined();
    expect(dismissPromptNotification).toHaveBeenCalledOnce();

    const legacyDetector = createNativeAndroidDetector(createNative());
    await expect(
      legacyDetector.dismissPromptNotification?.(),
    ).resolves.toBeUndefined();
  });
});
