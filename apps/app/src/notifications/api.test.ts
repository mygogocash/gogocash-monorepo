import { describe, expect, it, vi } from "vitest";

import {
  coerceNotificationPreferences,
  createNotificationsApi,
  notificationPreferencesFallback,
} from "@mobile/notifications/api";

const serverState = {
  email: { enabled: true, available: true, comingSoon: false },
  line: { enabled: false, available: false, comingSoon: true },
  marketingInApp: { enabled: true, available: true, comingSoon: false },
  push: { enabled: false, available: true, comingSoon: false },
};

describe("createNotificationsApi", () => {
  it("getPreferences > given the session client > then it GETs /notifications/preferences", async () => {
    const get = vi.fn().mockResolvedValue(serverState);
    const api = createNotificationsApi({ get, patch: vi.fn() });

    await expect(api.getPreferences()).resolves.toEqual(serverState);
    expect(get).toHaveBeenCalledWith("/notifications/preferences");
  });

  it("updatePreferences > given an email toggle > then it PATCHes only the channel patch", async () => {
    const patch = vi.fn().mockResolvedValue(serverState);
    const api = createNotificationsApi({ get: vi.fn(), patch });

    await api.updatePreferences({ email: true });

    expect(patch).toHaveBeenCalledWith("/notifications/preferences", {
      email: true,
    });
  });

  it("updatePreferences > given the promotions switch > then it PATCHes marketingInApp alone", async () => {
    const patch = vi.fn().mockResolvedValue(serverState);
    const api = createNotificationsApi({ get: vi.fn(), patch });

    await expect(api.updatePreferences({ marketingInApp: true })).resolves.toEqual(serverState);

    expect(patch).toHaveBeenCalledWith("/notifications/preferences", {
      marketingInApp: true,
    });
  });
});

describe("coerceNotificationPreferences", () => {
  it("given a non-object payload > then it falls back to everything off", () => {
    expect(coerceNotificationPreferences(null)).toEqual(
      notificationPreferencesFallback,
    );
    expect(coerceNotificationPreferences("nope")).toEqual(
      notificationPreferencesFallback,
    );
  });

  it("given a partial payload > then missing flags read as false (never accidentally ON)", () => {
    // Fail-safe: a legacy/partial response must not render the email toggle ON
    // while the backend would refuse to send.
    expect(coerceNotificationPreferences({ email: {} })).toEqual({
      email: { enabled: false, available: false, comingSoon: false },
      line: notificationPreferencesFallback.line,
      marketingInApp: notificationPreferencesFallback.marketingInApp,
      push: notificationPreferencesFallback.push,
    });
  });

  it("given an API that predates the promo opt-in > then promotions read as off", () => {
    const { marketingInApp: _omitted, ...legacy } = serverState;
    expect(coerceNotificationPreferences(legacy).marketingInApp).toEqual({
      enabled: false,
      available: false,
      comingSoon: false,
    });
  });

  it("given truthy-but-not-true values > then they do not count as enabled", () => {
    expect(
      coerceNotificationPreferences({ email: { enabled: "yes", available: 1 } })
        .email,
    ).toEqual({ enabled: false, available: false, comingSoon: false });
  });

  it("given the real server shape > then it passes through unchanged", () => {
    expect(coerceNotificationPreferences(serverState)).toEqual(serverState);
  });

  it("given a partial push payload > then it remains opted out", () => {
    expect(
      coerceNotificationPreferences({ push: { available: true } }).push,
    ).toEqual({
      enabled: false,
      available: true,
      comingSoon: false,
    });
  });
});
