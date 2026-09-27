import { beforeEach, describe, expect, it, vi } from "vitest";

const trackClientEvent = vi.hoisted(() => vi.fn());

vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent,
}));

import {
  clearGoGoPassEntrySurface,
  peekGoGoPassEntrySurface,
  trackGoGoPassEntryTapped,
  trackGoGoPassEntryViewed,
  trackGoGoPassManageOpened,
  trackGoGoPassPaywallViewed,
  trackGoGoPassPeriodToggled,
  trackGoGoPassPlanChangeResult,
  trackGoGoPassPurchaseResult,
  trackGoGoPassPurchaseStarted,
  trackGoGoPassRestoreResult,
  trackGoGoPassUpsellEvent,
} from "@mobile/billing/gogopassTelemetry";

/*
 * GoGoPass analytics map, slice B5 (brief section 8). The helpers turn the
 * app's own billing answers into the schema's closed payloads: no price, no
 * product id, no app user id, no store message. The bus applies consent.
 */

beforeEach(() => {
  trackClientEvent.mockClear();
  clearGoGoPassEntrySurface();
});

describe("entry attribution", () => {
  it("given no entry tap > then the paywall counts as direct", () => {
    expect(peekGoGoPassEntrySurface()).toBe("direct");
  });

  it("given a tap > then emits entry_tapped and attributes the next paywall view", () => {
    trackGoGoPassEntryTapped("me_card", 1_000);

    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_entry_tapped", {
      surface: "me_card",
    });
    expect(peekGoGoPassEntrySurface(2_000)).toBe("me_card");
    // Peeking is pure: StrictMode may run a state initializer twice.
    expect(peekGoGoPassEntrySurface(2_000)).toBe("me_card");
  });

  it("given the tap is stale > then the paywall counts as direct", () => {
    trackGoGoPassEntryTapped("more_tile", 0);
    expect(peekGoGoPassEntrySurface(10 * 60_000 + 1)).toBe("direct");
  });

  it("given the paywall cleared it > then a later deep link is direct", () => {
    trackGoGoPassEntryTapped("quest_award", 0);
    clearGoGoPassEntrySurface();
    expect(peekGoGoPassEntrySurface(1)).toBe("direct");
  });

  it("emits entry_viewed with the surface only", () => {
    trackGoGoPassEntryViewed("withdraw_fee");
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_entry_viewed", {
      surface: "withdraw_fee",
    });
  });
});

describe("upsell row events", () => {
  it("maps shown, opened and dismissed onto the schema events", () => {
    trackGoGoPassUpsellEvent({ surface: "withdraw_fee", type: "shown" }, 5);
    trackGoGoPassUpsellEvent({ surface: "quest_award", type: "opened" }, 5);
    trackGoGoPassUpsellEvent({ surface: "withdraw_fee", type: "dismissed" }, 5);

    expect(trackClientEvent.mock.calls).toEqual([
      ["gogopass_entry_viewed", { surface: "withdraw_fee" }],
      ["gogopass_entry_tapped", { surface: "quest_award" }],
      ["gogopass_upsell_dismissed", { surface: "withdraw_fee" }],
    ]);
    expect(peekGoGoPassEntrySurface(6)).toBe("quest_award");
  });
});

describe("paywall events", () => {
  it("emits paywall_viewed without a platform of its own (the bus stamps it)", () => {
    trackGoGoPassPaywallViewed({
      surface: "direct",
      trialEligible: true,
      valueCardShown: false,
    });
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_paywall_viewed", {
      surface: "direct",
      trial_eligible: true,
      value_card_shown: false,
    });
  });

  it("emits period_toggled and purchase_started with the period and trial only", () => {
    trackGoGoPassPeriodToggled("annual");
    trackGoGoPassPurchaseStarted({ period: "monthly", trial: true });
    expect(trackClientEvent.mock.calls).toEqual([
      ["gogopass_period_toggled", { period: "annual" }],
      ["gogopass_purchase_started", { period: "monthly", trial: true }],
    ]);
  });
});

describe("purchase_result", () => {
  it.each([
    ["active", null, { outcome: "active" }],
    ["already_active", null, { outcome: "active", error_code: "already_active" }],
    ["cancelled", "purchase_cancelled", { outcome: "cancelled" }],
    ["error", "payment_pending", { outcome: "pending", error_code: "payment_pending" }],
    ["error", "entitlement_pending", { outcome: "pending", error_code: "entitlement_pending" }],
    ["error", "purchase_failed", { outcome: "error", error_code: "purchase_failed" }],
    ["error", null, { outcome: "error" }],
  ] as const)("given %s / %s > then %j", (outcome, code, expected) => {
    trackGoGoPassPurchaseResult(outcome, code);
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_purchase_result", expected);
  });
});

describe("restore_result", () => {
  it.each([
    [true, null, { outcome: "restored" }],
    [false, "entitlement_pending", { outcome: "not_found", error_code: "entitlement_pending" }],
    [false, "restore_unavailable", { outcome: "error", error_code: "restore_unavailable" }],
    [false, null, { outcome: "error" }],
  ] as const)("given restored=%s / %s > then %j", (restored, code, expected) => {
    trackGoGoPassRestoreResult(restored, code);
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_restore_result", expected);
  });
});

describe("plan_change_result", () => {
  it.each([
    ["annual", "changed", null, { from: "monthly", to: "annual", outcome: "changed" }],
    ["monthly", "scheduled", null, { from: "annual", to: "monthly", outcome: "scheduled" }],
    ["annual", "confirming", null, { from: "monthly", to: "annual", outcome: "confirming" }],
    ["annual", "cancelled", null, { from: "monthly", to: "annual", outcome: "cancelled" }],
    [
      "annual",
      "error",
      "payment_pending",
      { from: "monthly", to: "annual", outcome: "pending", error_code: "payment_pending" },
    ],
    [
      "monthly",
      "error",
      "plan_change_elsewhere",
      { from: "annual", to: "monthly", outcome: "error", error_code: "plan_change_elsewhere" },
    ],
  ] as const)("given to=%s / %s / %s > then %j", (to, outcome, code, expected) => {
    trackGoGoPassPlanChangeResult({ code, outcome, to });
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_plan_change_result", expected);
  });
});

describe("manage_opened", () => {
  it.each([
    ["app_store", "app_store"],
    ["play_store", "play_store"],
    ["rc_billing", "web"],
    [undefined, "unknown"],
    ["", "unknown"],
  ] as const)("classifies store %s as %s", (store, expected) => {
    trackGoGoPassManageOpened(store);
    expect(trackClientEvent).toHaveBeenCalledWith("gogopass_manage_opened", {
      store: expected,
    });
  });
});
