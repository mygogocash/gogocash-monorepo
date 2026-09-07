import { beforeEach, describe, expect, it, vi } from "vitest";

// Phase B telemetry — GoGoTrack has 11 schema events registered in
// packages/analytics-schema but only ~3 firing today (prompt-shown from native,
// two prompt actions). This module is the DRY chokepoint every mobile call
// site imports so:
//   1. TypeScript enforces the schema (payload shapes come from
//      @gogocash/analytics-schema, not stringly-typed literals).
//   2. When the schema owner adds `permission_type` or `disable_reason` we
//      change one file.
//   3. Behavior tests can mock this module instead of the bus.

const trackClientEvent = vi.hoisted(() => vi.fn());
const presentGoGoTrackPostActivationSurvey = vi.hoisted(() => vi.fn());

vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent,
}));

vi.mock("@mobile/analytics/presentGoGoTrackPostActivationSurvey", () => ({
  presentGoGoTrackPostActivationSurvey,
}));

describe("gototrack/telemetry", () => {
  beforeEach(() => {
    trackClientEvent.mockClear();
    presentGoGoTrackPostActivationSurvey.mockClear();
  });

  it("trackGoGoTrackPermissionRequested > emits gototrack_permission_requested with permission_type", async () => {
    const { trackGoGoTrackPermissionRequested } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPermissionRequested({
      permissionType: "usage_access",
      isReprompt: false,
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_permission_requested",
      { permission_type: "usage_access", is_reprompt: false },
    );
  });

  it("trackGoGoTrackPermissionGranted > emits gototrack_permission_granted with permission_type", async () => {
    const { trackGoGoTrackPermissionGranted } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPermissionGranted({ permissionType: "usage_access" });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_permission_granted",
      { permission_type: "usage_access" },
    );
  });

  it("trackGoGoTrackPermissionDenied > emits gototrack_permission_denied with permission_type", async () => {
    const { trackGoGoTrackPermissionDenied } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPermissionDenied({ permissionType: "usage_access" });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_permission_denied",
      { permission_type: "usage_access" },
    );
  });

  it("trackGoGoTrackPromptShown > emits gototrack_prompt_shown with merchant_id + trigger_source", async () => {
    const { trackGoGoTrackPromptShown } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPromptShown({
      merchantId: "shopee",
      triggerSource: "background",
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("gototrack_prompt_shown", {
      merchant_id: "shopee",
      trigger_source: "background",
    });
  });

  it("trackGoGoTrackPromptAccepted > emits gototrack_prompt_accepted with merchant_id", async () => {
    const { trackGoGoTrackPromptAccepted } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPromptAccepted({ merchantId: "lazada" });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_prompt_accepted",
      { merchant_id: "lazada" },
    );
  });

  it("trackGoGoTrackActivationStarted > emits cashback_activation_started with gototrack inventory", async () => {
    const { trackGoGoTrackActivationStarted } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackActivationStarted({
      merchantId: "shopee",
      merchantName: "Shopee TH",
    });

    expect(trackClientEvent).toHaveBeenCalledWith(
      "cashback_activation_started",
      expect.objectContaining({
        brand_id: "shopee",
        source_section: "gototrack",
        brand_name: "Shopee TH",
        inventory_kind: "gototrack",
      }),
    );
  });

  it("trackGoGoTrackActivationCompleted > emits gototrack_activation_completed and presents the PostHog survey", async () => {
    const { trackGoGoTrackActivationCompleted } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackActivationCompleted({
      merchantId: "shopee",
      activationEventId: "act-42",
      offerId: 101,
      networkMerchantId: 201,
      source: "gototrack",
      merchantName: "Shopee TH",
    });

    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_activation_completed",
      expect.objectContaining({
        merchant_id: "shopee",
        activation_event_id: "act-42",
        offer_id: 101,
        network_merchant_id: 201,
        source: "gototrack",
        brand_name: "Shopee TH",
        inventory_kind: "gototrack",
      }),
    );
    expect(presentGoGoTrackPostActivationSurvey).toHaveBeenCalledOnce();
  });

  it("trackGoGoTrackDeeplinkOpened > emits affiliate_link_opened with brand_id + activation_event_id (deeplink open)", async () => {
    // Phase B telemetry plan called for a "deeplink-opened event with
    // activation_event_id + merchant_id". The taxonomy already has
    // `affiliate_link_opened` (routed to PH + GA) — reuse it with the
    // GoGoTrack activation-event id in the payload rather than minting a
    // near-duplicate event that would fragment the funnel.
    const { trackGoGoTrackDeeplinkOpened } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackDeeplinkOpened({
      merchantId: "shopee",
      activationEventId: "act-42",
      merchantName: "Shopee TH",
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "affiliate_link_opened",
      expect.objectContaining({
        brand_id: "shopee",
        open_method: "app_deeplink",
        activation_event_id: "act-42",
        brand_name: "Shopee TH",
        inventory_kind: "gototrack",
        occurred_local_date: expect.any(String),
        occurred_local_hour: expect.any(Number),
      }),
    );
  });

  it("trackGoGoTrackDisabled > emits gototrack_disabled with disable_reason", async () => {
    const { trackGoGoTrackDisabled } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackDisabled({ disableReason: "settings_toggle" });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("gototrack_disabled", {
      disable_reason: "settings_toggle",
    });
  });
});
