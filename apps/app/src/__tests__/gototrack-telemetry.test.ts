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

const writePending = vi.hoisted(() => vi.fn());
const consumeDueSurvey = vi.hoisted(() => vi.fn());

vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent,
}));

vi.mock("@mobile/analytics/adapters", () => ({
  getRegisteredAnalyticsAdapter: () => ({ name: "PH", track: vi.fn() }),
}));

vi.mock("@mobile/analytics/goGoTrackSurveyPending", () => ({
  writePending,
  consumeDueSurvey,
}));

vi.mock("@mobile/analytics/presentGoGoTrackPostActivationSurvey", () => ({
  presentGoGoTrackPostActivationSurvey,
}));

describe("gototrack/telemetry", () => {
  beforeEach(() => {
    trackClientEvent.mockClear();
    presentGoGoTrackPostActivationSurvey.mockClear();
    writePending.mockReset();
    writePending.mockResolvedValue(undefined);
    consumeDueSurvey.mockReset();
    consumeDueSurvey.mockResolvedValue(null);
  });

  it("trackGoGoTrackSettingsReturnedWithoutGrant > emits the drop-off event and never throws", async () => {
    const { trackGoGoTrackSettingsReturnedWithoutGrant } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackSettingsReturnedWithoutGrant({
      permissionType: "usage_access",
      attempts: 2,
    });
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_settings_returned_without_grant",
      { permission_type: "usage_access", attempts: 2 },
    );

    trackClientEvent.mockImplementationOnce(() => {
      throw new Error("bus down");
    });
    expect(() =>
      trackGoGoTrackSettingsReturnedWithoutGrant({
        permissionType: "usage_access",
        attempts: 1,
      }),
    ).not.toThrow();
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

  it("trackGoGoTrackPermissionGranted > emits gototrack_permission_granted + system_permission_outcome", async () => {
    const { trackGoGoTrackPermissionGranted } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPermissionGranted({ permissionType: "usage_access" });

    expect(trackClientEvent).toHaveBeenCalledTimes(2);
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      1,
      "gototrack_permission_granted",
      { permission_type: "usage_access" },
    );
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      2,
      "system_permission_outcome",
      {
        permission: "usage_access",
        outcome: "grant",
        prompt_context: "gototrack",
      },
    );
  });

  it("trackGoGoTrackPermissionDenied > emits gototrack_permission_denied + system_permission_outcome", async () => {
    const { trackGoGoTrackPermissionDenied } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackPermissionDenied({ permissionType: "usage_access" });

    expect(trackClientEvent).toHaveBeenCalledTimes(2);
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      1,
      "gototrack_permission_denied",
      { permission_type: "usage_access" },
    );
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      2,
      "system_permission_outcome",
      {
        permission: "usage_access",
        outcome: "deny",
        prompt_context: "gototrack",
      },
    );
  });

  it("trackGoGoTrackOpenSettings > emits system_permission_outcome open_settings", async () => {
    const { trackGoGoTrackOpenSettings } = await import(
      "@mobile/gototrack/telemetry"
    );

    trackGoGoTrackOpenSettings({
      permissionType: "usage_access",
      outcome: "opened",
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "usage_access",
      outcome: "open_settings",
      prompt_context: "gototrack",
      open_settings_result: "opened",
      open_settings_method: "usage_access_settings",
    });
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

  it("trackGoGoTrackActivationCompleted > records a pending survey for the next session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-16T10:00:00Z"));
    try {
      const { trackGoGoTrackActivationCompleted } = await import(
        "@mobile/gototrack/telemetry"
      );

      trackGoGoTrackActivationCompleted({
        merchantId: "shopee",
        activationEventId: "act-42",
      });

      expect(writePending).toHaveBeenCalledWith({
        merchantId: "shopee",
        activationEventId: "act-42",
        completedAt: Date.parse("2026-10-16T10:00:00Z"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("trackGoGoTrackActivationCompleted > never throws when the pending write fails", async () => {
    writePending.mockImplementation(() => {
      throw new Error("storage exploded");
    });
    const { trackGoGoTrackActivationCompleted } = await import(
      "@mobile/gototrack/telemetry"
    );

    expect(() =>
      trackGoGoTrackActivationCompleted({
        merchantId: "shopee",
        activationEventId: "act-42",
      }),
    ).not.toThrow();
    expect(presentGoGoTrackPostActivationSurvey).toHaveBeenCalledOnce();
  });

  it("armGoGoTrackPostActivationSurveyIfDue > emits the ready event once when a survey is due", async () => {
    consumeDueSurvey.mockResolvedValueOnce({
      merchantId: "shopee",
      activationEventId: "act-42",
      delayHours: 13,
    });
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await armGoGoTrackPostActivationSurveyIfDue();

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_post_activation_survey_ready",
      { merchant_id: "shopee", activation_event_id: "act-42", delay_hours: 13 },
    );
  });

  it("armGoGoTrackPostActivationSurveyIfDue > emits nothing when nothing is due", async () => {
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await armGoGoTrackPostActivationSurveyIfDue();

    expect(trackClientEvent).not.toHaveBeenCalled();
  });

  it("armGoGoTrackPostActivationSurveyIfDue > swallows storage failures", async () => {
    consumeDueSurvey.mockRejectedValueOnce(new Error("boom"));
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await expect(armGoGoTrackPostActivationSurveyIfDue()).resolves.toBeUndefined();
    expect(trackClientEvent).not.toHaveBeenCalled();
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
