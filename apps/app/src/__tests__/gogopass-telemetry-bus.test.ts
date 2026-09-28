import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: { version: "1.0.0", ios: { buildNumber: "1" }, android: { versionCode: 1 } },
  },
}));

import {
  _resetAnalyticsAmbientForTesting,
  _resetAnalyticsIdentityForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  clearGoGoPassEntrySurface,
  trackGoGoPassEntryTapped,
  trackGoGoPassManageOpened,
  trackGoGoPassPaywallViewed,
  trackGoGoPassPeriodToggled,
  trackGoGoPassPlanChangeResult,
  trackGoGoPassPurchaseResult,
  trackGoGoPassPurchaseStarted,
  trackGoGoPassRestoreResult,
  trackGoGoPassUpsellEvent,
} from "@mobile/billing/gogopassTelemetry";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";

/*
 * GoGoPass analytics map, slice B5: every client event travels the real bus
 * (consent gate, lifecycle check, projector) to PostHog and nowhere else. A
 * `planned` or unprojected event would be dropped here with a warning, which
 * is exactly the "does not fire in dev" failure this guards.
 */

type Captured = { event: string; props: Record<string, unknown> };

let posthog: Captured[];
let ga: Captured[];

function fireEveryClientEvent() {
  trackGoGoPassUpsellEvent({ surface: "withdraw_fee", type: "shown" });
  trackGoGoPassEntryTapped("me_card");
  trackGoGoPassPaywallViewed({ surface: "me_card", trialEligible: true, valueCardShown: false });
  trackGoGoPassPeriodToggled("annual");
  trackGoGoPassPurchaseStarted({ period: "annual", trial: false });
  trackGoGoPassPurchaseResult("error", "payment_pending");
  trackGoGoPassRestoreResult(true, null);
  trackGoGoPassManageOpened("play_store");
  trackGoGoPassPlanChangeResult({ code: null, outcome: "scheduled", to: "monthly" });
  trackGoGoPassUpsellEvent({ surface: "quest_award", type: "dismissed" });
}

beforeEach(() => {
  _resetConsentCacheForTesting();
  _resetAnalyticsAmbientForTesting();
  _resetAnalyticsIdentityForTesting();
  clearGoGoPassEntrySurface();
  posthog = [];
  ga = [];
  registerAnalyticsAdapter({ name: "PH", track: (event, props) => posthog.push({ event, props }) });
  registerAnalyticsAdapter({ name: "GA", track: (event, props) => ga.push({ event, props }) });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
  );
});

afterEach(() => {
  unregisterAnalyticsAdapter("PH");
  unregisterAnalyticsAdapter("GA");
  vi.unstubAllGlobals();
});

describe("GoGoPass events through the real analytics bus", () => {
  it("given product analytics consent > then all ten reach PostHog with their own props, and never GA", async () => {
    await writeGranularConsent({ marketing_analytics: true, product_analytics: true });
    const warn = vi.spyOn(console, "warn");

    // Granting consent emits its own audit event first; only ours are under test.
    posthog = [];
    ga = [];
    fireEveryClientEvent();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(ga).toEqual([]);
    const own = (props: Record<string, unknown>, keys: string[]) =>
      Object.fromEntries(keys.filter((key) => key in props).map((key) => [key, props[key]]));
    expect(
      posthog.map(({ event, props }) => [
        event,
        own(props, ["surface", "trial_eligible", "value_card_shown", "period", "trial", "outcome", "error_code", "store", "from", "to"]),
      ]),
    ).toEqual([
      ["gogopass_entry_viewed", { surface: "withdraw_fee" }],
      ["gogopass_entry_tapped", { surface: "me_card" }],
      ["gogopass_paywall_viewed", { surface: "me_card", trial_eligible: true, value_card_shown: false }],
      ["gogopass_period_toggled", { period: "annual" }],
      ["gogopass_purchase_started", { period: "annual", trial: false }],
      ["gogopass_purchase_result", { error_code: "payment_pending", outcome: "pending" }],
      ["gogopass_restore_result", { outcome: "restored" }],
      ["gogopass_manage_opened", { store: "play_store" }],
      ["gogopass_plan_change_result", { from: "annual", outcome: "scheduled", to: "monthly" }],
      ["gogopass_upsell_dismissed", { surface: "quest_award" }],
    ]);
    // Super properties ride along; nothing identifying the member or the purchase does.
    for (const { props } of posthog) {
      expect(props.platform).toBeDefined();
      for (const key of ["price", "product_id", "app_user_id", "email", "receipt", "amount"]) {
        expect(props).not.toHaveProperty(key);
      }
    }
  });

  it("given no product analytics consent > then nothing is sent", async () => {
    await writeGranularConsent({ product_analytics: false });
    posthog = [];
    ga = [];
    fireEveryClientEvent();
    expect(posthog).toEqual([]);
    expect(ga).toEqual([]);
  });
});
