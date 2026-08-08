import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetIosAppStateFallbackForTests } from "@mobile/gototrack/iosAppStateFallbackDetector";
import { selectGoGoTrackDetector } from "@mobile/gototrack/selectDetector";
import type { GototrackNativeModule } from "@mobile/gototrack/nativeDetector";
import { createGoGoTrackSession } from "@mobile/gototrack/session";
import {
  resolveGoGoTrackBackgroundPromptDisclosure,
  resolveGoGoTrackSettingRows,
} from "@mobile/gototrack/settingRows";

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

describe("GoGoTrack tracking-controls rows", () => {
  it("rows > given ios > then the Usage Access toggle is absent", () => {
    const fields = resolveGoGoTrackSettingRows("ios").map((row) => row.field);

    expect(fields).not.toContain("usageStatsEnabled");
    expect(fields).toEqual([
      "backgroundPromptsEnabled",
      "screenshotRecoveryEnabled",
    ]);
  });

  it("rows > given android or web > then the Usage Access toggle is present", () => {
    for (const platformOS of ["android", "web"]) {
      const fields = resolveGoGoTrackSettingRows(platformOS).map(
        (row) => row.field,
      );

      expect(fields).toEqual([
        "backgroundPromptsEnabled",
        "usageStatsEnabled",
        "screenshotRecoveryEnabled",
      ]);
    }
  });

  it("rows > given any platform > then the deferred notification-listener field stays unreachable", () => {
    for (const platformOS of ["android", "ios", "web"]) {
      const fields = resolveGoGoTrackSettingRows(platformOS).map(
        (row) => row.field,
      );

      expect(fields).not.toContain("notificationListenerEnabled");
    }
  });

  it("copy > given ios > then no Dynamic Island or Live Activity is promised", () => {
    const iosCopy = [
      ...resolveGoGoTrackSettingRows("ios").map((row) => `${row.title} ${row.body}`),
      resolveGoGoTrackBackgroundPromptDisclosure("ios"),
    ].join(" ");

    // Neither ships: ActivityKit is deferred in GototrackLiveActivityModule and
    // the build carries no widget extension or Family Controls entitlement.
    expect(iosCopy).not.toMatch(/Dynamic Island/i);
    expect(iosCopy).not.toMatch(/Live Activity/i);
    expect(iosCopy).not.toMatch(/iOS 17/i);
  });

  it("copy > given ios > then the prompt row states it is unavailable rather than inheriting android wording", () => {
    // Absence assertions alone are not enough: collapsing the iOS branch to the
    // Android string would satisfy every "not.toMatch" above while telling an
    // iOS user a status notification appears while they shop. It cannot.
    const iosBody = resolveGoGoTrackSettingRows("ios").find(
      (row) => row.field === "backgroundPromptsEnabled",
    )?.body;
    const androidBody = resolveGoGoTrackSettingRows("android").find(
      (row) => row.field === "backgroundPromptsEnabled",
    )?.body;

    expect(iosBody).toBeDefined();
    expect(iosBody).not.toBe(androidBody);
    expect(iosBody).not.toMatch(/status notification/i);
    expect(iosBody).toMatch(/not available on ios/i);

    const iosDisclosure = resolveGoGoTrackBackgroundPromptDisclosure("ios");
    expect(iosDisclosure).not.toBe(
      resolveGoGoTrackBackgroundPromptDisclosure("android"),
    );
    expect(iosDisclosure).toMatch(/android-only/i);
  });

  it("copy > given android > then the status-notification behaviour is still described", () => {
    const androidRows = resolveGoGoTrackSettingRows("android");
    const backgroundRow = androidRows.find(
      (row) => row.field === "backgroundPromptsEnabled",
    );

    expect(backgroundRow?.body).toContain("status notification");
    expect(resolveGoGoTrackBackgroundPromptDisclosure("android")).toContain(
      "enable background cashback notifications",
    );
  });
});
