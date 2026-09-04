import { describe, expect, it, vi } from "vitest";

// Phase B telemetry — session now imports gototrack/telemetry which pulls
// expo-constants. Stub the emitters for these node-only tests; behavior is
// covered in gototrack-telemetry.test.ts.
vi.mock("@mobile/gototrack/telemetry", () => ({
  trackGoGoTrackPermissionRequested: vi.fn(),
  trackGoGoTrackPermissionGranted: vi.fn(),
  trackGoGoTrackPermissionDenied: vi.fn(),
  trackGoGoTrackActivationCompleted: vi.fn(),
}));

import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import { createGoGoTrackSession } from "@mobile/gototrack/session";

function detectorWithPackages(
  packages: Array<string | null>,
): GoGoTrackDetector {
  return {
    getCurrentForegroundPackage: vi.fn(async () => packages.shift() ?? null),
    hasNotificationListenerPermission: vi.fn(async () => false),
    hasUsageAccessPermission: vi.fn(async () => true),
    isAndroidSupported: vi.fn(() => true),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    openUsageAccessSettings: vi.fn(async () => undefined),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
  };
}

describe("GoGoTrack session stale match clearing", () => {
  it("polling > given the foreground app becomes unsupported > clears the surfaced merchant match", async () => {
    const detector = detectorWithPackages(["com.shopee.th", "com.unknown.app"]);
    const api = {
      detect: vi.fn(async ({ packageName }: { packageName?: string }) =>
        packageName === "com.shopee.th"
          ? {
              matched: true,
              merchantId: "shopee",
              merchantName: "Shopee",
              offerId: 101,
              networkMerchantId: 201,
              recommendedAction: "activate" as const,
            }
          : { matched: false },
      ),
    };
    const onChange = vi.fn();
    const session = createGoGoTrackSession({
      isMerchantPackage: () => true, api, detector, onChange });

    await session.start();
    await session.poll();

    expect(session.getState().lastMatch?.response.merchantId).toBe("shopee");

    await session.poll();

    expect(session.getState().lastMatch).toBeNull();
    expect(api.detect).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalled();
  });

  it("polling > given detection API rejects after a match > clears the surfaced merchant match", async () => {
    const detector = detectorWithPackages(["com.shopee.th", "com.lazada.th"]);
    const api = {
      detect: vi
        .fn()
        .mockResolvedValueOnce({
          matched: true,
          merchantId: "shopee",
          merchantName: "Shopee",
          offerId: 101,
          networkMerchantId: 201,
        })
        .mockRejectedValueOnce(new Error("GoGoTrack tracking is disabled")),
    };
    const onChange = vi.fn();
    const session = createGoGoTrackSession({
      isMerchantPackage: () => true, api, detector, onChange });

    await session.start();
    await session.poll();

    expect(session.getState().lastMatch?.response.merchantId).toBe("shopee");

    await session.poll();

    expect(session.getState().lastMatch).toBeNull();
    expect(api.detect).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalled();
  });

  it("polling > given cooldown suppresses repeat detect for the same merchant > keeps the actionable match", async () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    let currentTime = now.getTime();
    const detector = detectorWithPackages(["com.shopee.th", "com.shopee.th"]);
    const api = {
      detect: vi.fn(async ({ packageName }: { packageName?: string }) =>
        packageName === "com.shopee.th"
          ? {
              matched: true,
              merchantId: "shopee",
              merchantName: "Shopee",
              offerId: 101,
              networkMerchantId: 201,
              recommendedAction: "activate" as const,
            }
          : { matched: false },
      ),
    };
    const session = createGoGoTrackSession({
      isMerchantPackage: () => true,
      api,
      detector,
      cooldownMs: 60_000,
      now: () => new Date(currentTime),
    });

    await session.start();
    await session.poll();
    expect(session.getState().lastMatch?.response.merchantId).toBe("shopee");

    currentTime += 1000;
    await session.poll();

    expect(session.getState().lastMatch?.response.merchantId).toBe("shopee");
    expect(api.detect).toHaveBeenCalledTimes(1);
  });
});
