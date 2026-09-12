import { beforeEach, describe, expect, it, vi } from "vitest";

const trackClientEvent = vi.hoisted(() => vi.fn());

vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent,
}));

describe("systemPermissionTelemetry (#2653)", () => {
  beforeEach(() => {
    trackClientEvent.mockClear();
  });

  it("emits system_permission_outcome with permission + outcome", async () => {
    const { trackSystemPermissionOutcome } = await import(
      "@mobile/consent/systemPermissionTelemetry"
    );

    trackSystemPermissionOutcome({
      permission: "notifications",
      outcome: "grant",
      promptContext: "account_settings",
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "notifications",
      outcome: "grant",
      prompt_context: "account_settings",
    });
  });

  it("includes open_settings_result + method when outcome is open_settings", async () => {
    const { trackSystemPermissionOutcome } = await import(
      "@mobile/consent/systemPermissionTelemetry"
    );

    trackSystemPermissionOutcome({
      permission: "camera",
      outcome: "open_settings",
      promptContext: "spend_slip",
      openSettingsResult: "opened",
      openSettingsMethod: "linking_open_settings",
    });

    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "camera",
      outcome: "open_settings",
      prompt_context: "spend_slip",
      open_settings_result: "opened",
      open_settings_method: "linking_open_settings",
    });
  });
});

describe("pushPermissionTelemetry (#2653)", () => {
  beforeEach(() => {
    trackClientEvent.mockClear();
  });

  it("grant dual-emits push_permission_granted + system_permission_outcome", async () => {
    const { trackPushPermissionGranted } = await import(
      "@mobile/push/pushPermissionTelemetry"
    );

    trackPushPermissionGranted();

    expect(trackClientEvent).toHaveBeenCalledTimes(2);
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      1,
      "push_permission_granted",
      { prompt_context: "account_settings" },
    );
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      2,
      "system_permission_outcome",
      {
        permission: "notifications",
        outcome: "grant",
        prompt_context: "account_settings",
      },
    );
  });

  it("deny dual-emits push_permission_denied + system_permission_outcome", async () => {
    const { trackPushPermissionDenied } = await import(
      "@mobile/push/pushPermissionTelemetry"
    );

    trackPushPermissionDenied({ isReprompt: true });

    expect(trackClientEvent).toHaveBeenCalledTimes(2);
    expect(trackClientEvent).toHaveBeenNthCalledWith(
      2,
      "system_permission_outcome",
      {
        permission: "notifications",
        outcome: "deny",
        prompt_context: "account_settings",
        is_reprompt: true,
      },
    );
  });

  it("open_settings emits system_permission_outcome only", async () => {
    const { trackPushOpenSettings } = await import(
      "@mobile/push/pushPermissionTelemetry"
    );

    trackPushOpenSettings({
      outcome: "opened",
      method: "android_notification_settings",
    });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "notifications",
      outcome: "open_settings",
      prompt_context: "account_settings",
      open_settings_result: "opened",
      open_settings_method: "android_notification_settings",
    });
  });
});

describe("spendMediaPermissionTelemetry (#2653)", () => {
  beforeEach(() => {
    trackClientEvent.mockClear();
  });

  it("grant emits system_permission_outcome for photos", async () => {
    const { trackSpendMediaPermissionGranted } = await import(
      "@mobile/spend/spendMediaPermissionTelemetry"
    );

    trackSpendMediaPermissionGranted({ source: "photos" });

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "photos",
      outcome: "grant",
      prompt_context: "spend_slip",
    });
  });

  it("deny emits system_permission_outcome for camera", async () => {
    const { trackSpendMediaPermissionDenied } = await import(
      "@mobile/spend/spendMediaPermissionTelemetry"
    );

    trackSpendMediaPermissionDenied({ source: "camera", isReprompt: true });

    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "camera",
      outcome: "deny",
      prompt_context: "spend_slip",
      is_reprompt: true,
    });
  });

  it("open_settings uses denied source when provided", async () => {
    const { trackSpendMediaOpenSettings } = await import(
      "@mobile/spend/spendMediaPermissionTelemetry"
    );

    trackSpendMediaOpenSettings({
      outcome: "opened",
      method: "linking_open_settings",
      source: "camera",
    });

    expect(trackClientEvent).toHaveBeenCalledWith("system_permission_outcome", {
      permission: "camera",
      outcome: "open_settings",
      prompt_context: "spend_slip",
      open_settings_result: "opened",
      open_settings_method: "linking_open_settings",
    });
  });

  it("requested stays a no-op (AC covers grant/deny/open_settings only)", async () => {
    const { trackSpendMediaPermissionRequested } = await import(
      "@mobile/spend/spendMediaPermissionTelemetry"
    );

    trackSpendMediaPermissionRequested({ source: "photos" });
    expect(trackClientEvent).not.toHaveBeenCalled();
  });
});

describe("system_permission_outcome schema contract (#2653)", () => {
  it("is catalogued, PH-only, active, and pii:none", async () => {
    const {
      EVENT_METADATA,
      EVENT_ROUTING_POLICY,
      projectEventPayload,
    } = await import("@gogocash/analytics-schema");

    expect(EVENT_ROUTING_POLICY.system_permission_outcome).toEqual(["PH"]);
    expect(EVENT_METADATA.system_permission_outcome.pii).toBe("none");
    expect(EVENT_METADATA.system_permission_outcome.source).toBe("client");
    expect(EVENT_METADATA.system_permission_outcome.lifecycle).toBe("active");
    expect(EVENT_METADATA.push_permission_granted.lifecycle).toBe("active");

    const projected = projectEventPayload(
      "system_permission_outcome",
      {
        permission: "notifications",
        outcome: "grant",
        prompt_context: "account_settings",
        platform: "ios",
        email: "should-strip@example.com",
        destination_url: "https://evil.example",
      },
      { side: "client" },
    );

    expect(projected).toMatchObject({
      permission: "notifications",
      outcome: "grant",
      prompt_context: "account_settings",
      platform: "ios",
    });
    expect(projected).not.toHaveProperty("email");
    expect(projected).not.toHaveProperty("destination_url");
  });
});
