import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  ANALYTICS_EVENTS,
  trackLaunchVariantCompleted,
  trackLaunchVariantShown,
  trackLaunchVariantSkipped,
} from "@mobile/analytics/events";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";

function makeAdapter() {
  const capture = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => capture(event, props),
    captureException: () => {},
  });
  return capture;
}

function launchCalls(capture: ReturnType<typeof vi.fn>): string[] {
  return capture.mock.calls
    .map(([event]) => String(event))
    .filter((event) => event.startsWith("launch_"));
}

describe("Launch V2 analytics helpers (splash brief §12)", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("names the three schema events", () => {
    expect(ANALYTICS_EVENTS.launchVariantShown).toBe("launch_variant_shown");
    expect(ANALYTICS_EVENTS.launchVariantSkipped).toBe(
      "launch_variant_skipped",
    );
    expect(ANALYTICS_EVENTS.launchVariantCompleted).toBe(
      "launch_variant_completed",
    );
  });

  it("given product_analytics consent > then each helper emits the snake_case schema payload", async () => {
    await writeGranularConsent({ product_analytics: true });
    const capture = makeAdapter();

    trackLaunchVariantShown({
      variant: "intro",
      reason: "first_run",
      motion: "full",
      decisionMs: 212.6,
    });
    trackLaunchVariantSkipped({
      variant: "intro",
      phase: "burst",
      atMs: 760.2,
    });
    trackLaunchVariantCompleted({
      variant: "minimal",
      reason: "signed_in",
      motion: "reduced",
      durationMs: 1934.4,
      waitMs: 1600,
      capped: false,
      skipped: false,
    });

    expect(capture).toHaveBeenCalledWith(
      "launch_variant_shown",
      expect.objectContaining({
        variant: "intro",
        reason: "first_run",
        motion: "full",
        decision_ms: 213,
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "launch_variant_skipped",
      expect.objectContaining({ variant: "intro", phase: "burst", at_ms: 760 }),
    );
    expect(capture).toHaveBeenCalledWith(
      "launch_variant_completed",
      expect.objectContaining({
        variant: "minimal",
        reason: "signed_in",
        motion: "reduced",
        duration_ms: 1934,
        wait_ms: 1600,
        capped: false,
        skipped: false,
      }),
    );
  });

  it("given no consent yet (a brand-new install during the intro) > then nothing is sent, and nothing is queued", async () => {
    await writeGranularConsent({ product_analytics: false });
    const capture = makeAdapter();

    trackLaunchVariantShown({
      variant: "intro",
      reason: "first_run",
      motion: "full",
      decisionMs: 100,
    });
    trackLaunchVariantCompleted({
      variant: "intro",
      reason: "first_run",
      motion: "full",
      durationMs: 1340,
      waitMs: 0,
      capped: false,
      skipped: false,
    });
    expect(launchCalls(capture)).toEqual([]);

    // Granting consent afterwards must not replay what was dropped. (The grant
    // itself emits consent_granted, a legitimate-interest event — not ours.)
    await writeGranularConsent({ product_analytics: true });
    expect(launchCalls(capture)).toEqual([]);
  });
});
