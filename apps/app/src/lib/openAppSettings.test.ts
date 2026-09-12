import { beforeEach, describe, expect, it, vi } from "vitest";
import { Linking } from "react-native";

import {
  openAppSettings,
  resolveOpenAppSettingsPlan,
} from "@mobile/lib/openAppSettings";

// react-native-web (vitest node alias) omits openSettings / sendIntent; the
// production native Linking has both. Patch them onto the shared object so
// default-wiring tests exercise the real helpers without RN-web gaps.
const openSettingsSpy = vi.fn(async () => undefined);
const sendIntentSpy = vi.fn(async () => undefined);

beforeEach(() => {
  openSettingsSpy.mockReset();
  sendIntentSpy.mockReset();
  openSettingsSpy.mockResolvedValue(undefined);
  sendIntentSpy.mockResolvedValue(undefined);
  Object.assign(Linking, {
    openSettings: openSettingsSpy,
    sendIntent: sendIntentSpy,
  });
});

describe("resolveOpenAppSettingsPlan (#2649)", () => {
  it("iOS app surface > linking_open_settings", () => {
    expect(resolveOpenAppSettingsPlan("ios", "app")).toEqual({
      ok: true,
      method: "linking_open_settings",
    });
  });

  it("iOS notifications surface > linking_open_settings (Notifications live in app Settings)", () => {
    expect(resolveOpenAppSettingsPlan("ios", "notifications")).toEqual({
      ok: true,
      method: "linking_open_settings",
    });
  });

  it("Android app surface > linking_open_settings", () => {
    expect(resolveOpenAppSettingsPlan("android", "app")).toEqual({
      ok: true,
      method: "linking_open_settings",
    });
  });

  it("Android notifications surface > android_notification_settings", () => {
    expect(resolveOpenAppSettingsPlan("android", "notifications")).toEqual({
      ok: true,
      method: "android_notification_settings",
    });
  });

  it("web > unsupported_platform (recovery is native-only)", () => {
    expect(resolveOpenAppSettingsPlan("web")).toEqual({
      ok: false,
      reason: "unsupported_platform",
    });
  });
});

describe("openAppSettings (#2649)", () => {
  it("default wiring > iOS uses Linking.openSettings", async () => {
    const result = await openAppSettings({
      platformOS: "ios",
      androidPackageName: null,
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openSettingsSpy).toHaveBeenCalledOnce();
    expect(sendIntentSpy).not.toHaveBeenCalled();
  });

  it("default wiring > Android notifications uses sendIntent with package extra", async () => {
    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({
      ok: true,
      method: "android_notification_settings",
    });
    expect(sendIntentSpy).toHaveBeenCalledExactlyOnceWith(
      "android.settings.APP_NOTIFICATION_SETTINGS",
      [{ key: "android.provider.extra.APP_PACKAGE", value: "co.gogocash.app" }],
    );
    expect(openSettingsSpy).not.toHaveBeenCalled();
  });

  it("iOS > opens Linking.openSettings and never touches notification intents", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "ios",
      surface: "notifications",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openAndroidNotificationSettings).not.toHaveBeenCalled();
  });

  it("Android app surface > opens Linking.openSettings", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "android",
      surface: "app",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openAndroidNotificationSettings).not.toHaveBeenCalled();
  });

  it("Android notifications > opens APP_NOTIFICATION_SETTINGS with package extra", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({
      ok: true,
      method: "android_notification_settings",
    });
    expect(openAndroidNotificationSettings).toHaveBeenCalledExactlyOnceWith(
      "co.gogocash.app",
    );
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("Android notifications > falls back to app Settings when package is missing", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: null,
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openAndroidNotificationSettings).not.toHaveBeenCalled();
  });

  it("Android notifications > falls back to app Settings when the intent rejects", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi
      .fn()
      .mockRejectedValue(new Error("ActivityNotFound"));

    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openAndroidNotificationSettings).toHaveBeenCalledOnce();
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("Android notifications > reports open_failed when intent and fallback both reject", async () => {
    const cause = new Error("settings unavailable");
    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      openSettings: vi.fn(async () => {
        throw cause;
      }),
      openAndroidNotificationSettings: vi
        .fn()
        .mockRejectedValue(new Error("ActivityNotFound")),
      androidPackageName: "co.gogocash.app",
    });

    expect(result).toEqual({ ok: false, reason: "open_failed", cause });
  });

  it("Android notifications > falls back when package resolver throws", async () => {
    const openSettings = vi.fn(async () => undefined);
    const openAndroidNotificationSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "android",
      surface: "notifications",
      openSettings,
      openAndroidNotificationSettings,
      androidPackageName: () => {
        throw new Error("expo-application missing");
      },
    });

    expect(result).toEqual({ ok: true, method: "linking_open_settings" });
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openAndroidNotificationSettings).not.toHaveBeenCalled();
  });

  it("web > reports unsupported_platform without opening anything", async () => {
    const openSettings = vi.fn(async () => undefined);

    const result = await openAppSettings({
      platformOS: "web",
      openSettings,
    });

    expect(result).toEqual({ ok: false, reason: "unsupported_platform" });
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("open failure > reports open_failed instead of throwing", async () => {
    const cause = new Error("settings unavailable");
    const result = await openAppSettings({
      platformOS: "ios",
      openSettings: vi.fn(async () => {
        throw cause;
      }),
    });

    expect(result).toEqual({ ok: false, reason: "open_failed", cause });
  });

  it("source contract > documents T3/T4 denied-recovery call sites", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(
      join(__dirname, "openAppSettings.ts"),
      "utf8",
    );

    expect(source).toContain("T3 / T4 CALLERS");
    expect(source).toContain('surface: "notifications"');
    expect(source).toContain("never on cold start");
    expect(source).toContain("android.settings.APP_NOTIFICATION_SETTINGS");
    expect(source).toContain("Linking.openSettings");
  });
});
