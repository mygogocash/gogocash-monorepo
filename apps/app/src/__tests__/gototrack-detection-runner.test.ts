import { describe, expect, it, vi } from "vitest";

import { createGoGoTrackDetectionRunner } from "@mobile/gototrack/detectionRunner";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";

function createDetector(overrides: Partial<GoGoTrackDetector> = {}): GoGoTrackDetector {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => true),
    openUsageAccessSettings: vi.fn(async () => undefined),
    hasNotificationListenerPermission: vi.fn(async () => false),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => "com.shopee.th"),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("GoGoTrack detection runner", () => {
  it("permissions > given usage access denied > then detector does not start", async () => {
    const detector = createDetector({
      hasUsageAccessPermission: vi.fn(async () => false),
    });
    const api = { detect: vi.fn() };
    const runner = createGoGoTrackDetectionRunner({
      isMerchantPackage: () => true, api, detector });

    await expect(runner.start()).resolves.toEqual({
      reason: "usage_permission_denied",
      started: false,
    });

    expect(detector.startDetection).not.toHaveBeenCalled();
    expect(api.detect).not.toHaveBeenCalled();
  });

  it("detection runner > given foreground package > then uploads Android package detection", async () => {
    const detector = createDetector();
    const api = { detect: vi.fn(async () => ({ matched: true })) };
    const runner = createGoGoTrackDetectionRunner({
      isMerchantPackage: () => true,
      api,
      appVersion: "1.2.3",
      detector,
      now: () => new Date("2026-05-23T09:00:00.000Z"),
    });

    await expect(runner.start()).resolves.toEqual({ started: true });
    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: true,
      packageName: "com.shopee.th",
      suppressed: false,
    });

    expect(api.detect).toHaveBeenCalledWith({
      appVersion: "1.2.3",
      method: "android_package",
      observedAt: "2026-05-23T09:00:00.000Z",
      packageName: "com.shopee.th",
      platform: "android",
    });
  });

  it("throttling > given repeated merchant detections > then suppresses duplicates", async () => {
    let currentTime = new Date("2026-05-23T09:00:00.000Z");
    const detector = createDetector();
    const api = { detect: vi.fn(async () => ({ matched: true })) };
    const runner = createGoGoTrackDetectionRunner({
      isMerchantPackage: () => true,
      api,
      cooldownMs: 30_000,
      detector,
      now: () => currentTime,
    });

    await runner.start();
    await runner.pollForegroundPackage();
    currentTime = new Date("2026-05-23T09:00:10.000Z");

    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: false,
      packageName: "com.shopee.th",
      suppressed: true,
    });

    expect(api.detect).toHaveBeenCalledTimes(1);
  });

  it("throttling > given concurrent polls before detect resolves > then sends only one POST", async () => {
    let resolveDetect: ((value: { matched: boolean }) => void) | undefined;
    const detectPromise = new Promise<{ matched: boolean }>((resolve) => {
      resolveDetect = resolve;
    });
    const api = {
      detect: vi.fn(() => detectPromise),
    };
    const runner = createGoGoTrackDetectionRunner({
      isMerchantPackage: () => true,
      api,
      cooldownMs: 30_000,
      detector: createDetector(),
      now: () => new Date("2026-05-23T09:00:00.000Z"),
    });

    await runner.start();
    const firstPoll = runner.pollForegroundPackage();
    const secondPoll = runner.pollForegroundPackage();

    resolveDetect?.({ matched: true });
    await expect(firstPoll).resolves.toEqual({
      detected: true,
      packageName: "com.shopee.th",
      suppressed: false,
    });
    await expect(secondPoll).resolves.toEqual({
      detected: false,
      packageName: "com.shopee.th",
      suppressed: true,
    });

    expect(api.detect).toHaveBeenCalledTimes(1);
  });

  it("throttling > given detection upload fails > then does not suppress retry", async () => {
    const detector = createDetector();
    const api = {
      detect: vi
        .fn()
        .mockRejectedValueOnce(new Error("network unavailable"))
        .mockResolvedValueOnce({ matched: true }),
    };
    const runner = createGoGoTrackDetectionRunner({
      isMerchantPackage: () => true,
      api,
      cooldownMs: 30_000,
      detector,
      now: () => new Date("2026-05-23T09:00:00.000Z"),
    });

    await runner.start();
    await expect(runner.pollForegroundPackage()).rejects.toThrow("network unavailable");
    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: true,
      packageName: "com.shopee.th",
      suppressed: false,
    });

    expect(api.detect).toHaveBeenCalledTimes(2);
  });
});

/**
 * #973 — the runner used to POST whatever `getCurrentForegroundPackage()`
 * returned, so opening a banking app, a dating app or a health app produced an
 * upload naming it. The store privacy contract lists "No raw UsageEvents
 * timeline upload" and "No broad installed-app inventory upload" as explicit
 * NON-GOALS, and the Play restricted-permission declaration plus the prominent
 * disclosure are written from that contract — so the behaviour has to be true
 * before the forms are filed, not just claimed.
 *
 * The guardrail that existed only asserted that the markdown file CONTAINED that
 * sentence. These assert the runner's payload instead: the catalogue is already
 * fetched for matching, so a non-merchant package can be dropped locally and
 * never leave the device. `isMerchantPackage` is a REQUIRED option precisely so
 * a future caller cannot quietly reintroduce broad upload by omitting it.
 */
describe("GoGoTrack detection runner > merchant-package filter (#973)", () => {
  it("given a non-merchant foreground package > then nothing is uploaded", async () => {
    const detector = createDetector({
      getCurrentForegroundPackage: vi.fn(async () => "com.some.bank"),
    });
    const api = { detect: vi.fn(async () => ({ matched: false })) };
    const runner = createGoGoTrackDetectionRunner({
      api,
      detector,
      isMerchantPackage: (pkg) => pkg === "com.shopee.th",
    });

    await runner.start();
    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: false,
      packageName: "com.some.bank",
      suppressed: true,
    });

    expect(api.detect).not.toHaveBeenCalled();
  });

  it("given a merchant foreground package > then it is still uploaded", async () => {
    const detector = createDetector();
    const api = { detect: vi.fn(async () => ({ matched: true })) };
    const runner = createGoGoTrackDetectionRunner({
      api,
      detector,
      isMerchantPackage: (pkg) => pkg === "com.shopee.th",
    });

    await runner.start();
    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: true,
      packageName: "com.shopee.th",
      suppressed: false,
    });

    expect(api.detect).toHaveBeenCalledTimes(1);
  });

  it("given a non-merchant package > then it does not consume a cooldown slot", async () => {
    // Filtering happens before cooldown bookkeeping, so a stream of unrelated
    // apps cannot evict or delay a real merchant's next legitimate detection.
    let current = "com.some.bank";
    const detector = createDetector({
      getCurrentForegroundPackage: vi.fn(async () => current),
    });
    const api = { detect: vi.fn(async () => ({ matched: true })) };
    const runner = createGoGoTrackDetectionRunner({
      api,
      cooldownMs: 30_000,
      detector,
      isMerchantPackage: (pkg) => pkg === "com.shopee.th",
      now: () => new Date("2026-05-23T09:00:00.000Z"),
    });

    await runner.start();
    await runner.pollForegroundPackage();
    current = "com.shopee.th";
    await expect(runner.pollForegroundPackage()).resolves.toEqual({
      detected: true,
      packageName: "com.shopee.th",
      suppressed: false,
    });

    expect(api.detect).toHaveBeenCalledTimes(1);
  });
});
