import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetIosAppStateFallbackForTests } from "@mobile/gototrack/iosAppStateFallbackDetector";
import { selectGoGoTrackDetector } from "@mobile/gototrack/selectDetector";
import type { GototrackNativeModule } from "@mobile/gototrack/nativeDetector";
import { createGoGoTrackSession } from "@mobile/gototrack/session";
import { GOTOTRACK_GUIDE_COPY } from "@mobile/screens/guide/gototrack/gototrackGuideCopy";

// The Android module, if it were ever reachable on iOS, would happily report a
// foreground package. Every assertion below that iOS detects nothing is only
// meaningful because this fake would have said otherwise.
function fakeNative(): GototrackNativeModule {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: async () => true,
    openUsageAccessSettings: async () => undefined,
    getCurrentForegroundPackage: async () => "com.shopee.th",
    startDetection: async () => undefined,
    stopDetection: async () => undefined,
    syncBackgroundPromptConfig: async () => undefined,
  };
}

function iosDetector(subscribe = vi.fn(() => () => undefined)) {
  const loadNativeModule = vi.fn(() => fakeNative());
  const detector = selectGoGoTrackDetector({
    isAndroid: false,
    isIos: true,
    loadNativeModule,
    subscribeAppState: subscribe,
  });
  return { detector, loadNativeModule, subscribe };
}

beforeEach(() => {
  resetIosAppStateFallbackForTests();
});

describe("GoGoTrack detector platform selection > iOS branch", () => {
  it("selection > given ios with app-state subscription > then the app-state fallback, never the android module", () => {
    const { detector, loadNativeModule, subscribe } = iosDetector();

    expect(subscribe).toHaveBeenCalledOnce();
    // iOS must not reach into the Android-only native module: its
    // expo-module.config.json declares `platforms: ["android"]`, so requiring it
    // in an iOS bundle is a hard failure, not a degraded path.
    expect(loadNativeModule).not.toHaveBeenCalled();
    expect(detector.isAndroidSupported()).toBe(false);
  });

  it("selection > given ios > then no usage-access surface is claimed", async () => {
    const { detector } = iosDetector();

    await expect(detector.hasUsageAccessPermission()).resolves.toBe(false);
    await expect(detector.openUsageAccessSettings()).resolves.toBeUndefined();
    await expect(
      detector.hasNotificationListenerPermission(),
    ).resolves.toBe(false);
  });

  it("selection > given ios > then no foreground package is ever produced", async () => {
    const { detector } = iosDetector();

    await detector.startDetection();
    await expect(detector.getCurrentForegroundPackage()).resolves.toBeNull();
  });

  it("selection > given ios > then the native background-monitor sync is absent so the config write short-circuits", () => {
    const { detector } = iosDetector();

    // `syncBackgroundPromptMonitorConfig` returns early when this is undefined.
    // Its presence would mean iOS resolves a JWT for a monitor that cannot run.
    expect(detector.syncBackgroundPromptConfig).toBeUndefined();
  });

  it("selection > given ios without an app-state subscription > then the unsupported no-op detector", () => {
    const loadNativeModule = vi.fn(() => fakeNative());
    const detector = selectGoGoTrackDetector({
      isAndroid: false,
      isIos: true,
      loadNativeModule,
    });

    expect(detector.isAndroidSupported()).toBe(false);
    expect(loadNativeModule).not.toHaveBeenCalled();
  });
});

describe("GoGoTrack session > iOS branch", () => {
  it("poll > given the ios detector > then nothing is uploaded and no match ever surfaces", async () => {
    const { detector } = iosDetector();
    const detect = vi.fn(async () => ({ matched: true }) as never);

    const session = createGoGoTrackSession({
      api: { detect },
      detector,
      // Deliberately permissive: even an allow-everything catalogue must not
      // produce an upload, because iOS never resolves a package to filter.
      isMerchantPackage: () => true,
    });

    await session.start();
    await session.poll();

    expect(detect).not.toHaveBeenCalled();
    expect(session.getState().lastMatch).toBeNull();
    expect(session.getState().supported).toBe(false);
  });
});

// The old tracking-controls rows (settingRows.ts, with their iOS wording) went
// with the settings sub-page: the GoGoTrack page (design approved 2026-10-23)
// is Android-only and iOS never reaches it. Its words still must not promise
// what iOS cannot ship.
describe("GoGoTrack page copy > iOS promises", () => {
  it("copy > then no Dynamic Island, Live Activity or iOS-version promise", () => {
    const words = Object.values(GOTOTRACK_GUIDE_COPY).join(" ");

    // Neither ships: ActivityKit is deferred in GototrackLiveActivityModule and
    // the build carries no widget extension or Family Controls entitlement.
    expect(words).not.toMatch(/Dynamic Island/i);
    expect(words).not.toMatch(/Live Activity/i);
    expect(words).not.toMatch(/iOS 17/i);
  });
});
