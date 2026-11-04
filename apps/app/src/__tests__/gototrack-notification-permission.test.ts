import { describe, expect, it, vi } from "vitest";

import {
  createUnsupportedGoGoTrackDetector,
  type GoGoTrackDetector,
} from "@mobile/gototrack/detector";
import {
  askGoGoTrackNotificationPermission,
  readGoGoTrackNotificationPermission,
} from "@mobile/gototrack/notificationPermission";

function detectorWith(overrides: Partial<GoGoTrackDetector>): GoGoTrackDetector {
  return { ...createUnsupportedGoGoTrackDetector(), ...overrides };
}

/*
 * The "Remind me with a notification" switch (GoGoTrack page, design approved
 * 2026-10-23). The background reminder posts a notification, so on Android 13+
 * it is useless without POST_NOTIFICATIONS; the native monitor self-disarms
 * without it. The switch reads the real permission and asks for it.
 */
describe("GoGoTrack notifications permission", () => {
  it("read > given a native bridge > then reports what the phone holds", async () => {
    await expect(
      readGoGoTrackNotificationPermission(detectorWith({ hasNotificationPermission: async () => true })),
    ).resolves.toBe(true);
    await expect(
      readGoGoTrackNotificationPermission(detectorWith({ hasNotificationPermission: async () => false })),
    ).resolves.toBe(false);
  });

  it("read > given no bridge, or a failing one > then unknown (null), never a guess", async () => {
    await expect(readGoGoTrackNotificationPermission(createUnsupportedGoGoTrackDetector())).resolves.toBeNull();
    await expect(
      readGoGoTrackNotificationPermission(
        detectorWith({
          hasNotificationPermission: async () => {
            throw new Error("React context is unavailable");
          },
        }),
      ),
    ).resolves.toBeNull();
  });

  it("ask > given the phone grants > then true and no settings screen", async () => {
    const openNotificationSettings = vi.fn(async () => undefined);
    const granted = await askGoGoTrackNotificationPermission(
      detectorWith({ openNotificationSettings, requestNotificationPermission: async () => true }),
      34,
    );
    expect(granted).toBe(true);
    expect(openNotificationSettings).not.toHaveBeenCalled();
  });

  it("ask > given Android 13+ not granted > then false; the native ask already opened the app's notification settings", async () => {
    const openNotificationSettings = vi.fn(async () => undefined);
    const requestNotificationPermission = vi.fn(async () => false);
    const granted = await askGoGoTrackNotificationPermission(
      detectorWith({ openNotificationSettings, requestNotificationPermission }),
      33,
    );
    expect(granted).toBe(false);
    expect(requestNotificationPermission).toHaveBeenCalledOnce();
    expect(openNotificationSettings).not.toHaveBeenCalled();
  });

  it("ask > given Android 12 with notifications switched off > then opens the app's notification settings (no runtime permission to ask)", async () => {
    const openNotificationSettings = vi.fn(async () => undefined);
    const granted = await askGoGoTrackNotificationPermission(
      detectorWith({ openNotificationSettings, requestNotificationPermission: async () => false }),
      32,
    );
    expect(granted).toBe(false);
    expect(openNotificationSettings).toHaveBeenCalledOnce();
  });

  it("ask > given no bridge > then true: nothing to ask, the native monitor still checks before it posts", async () => {
    await expect(askGoGoTrackNotificationPermission(createUnsupportedGoGoTrackDetector(), null)).resolves.toBe(true);
  });

  it("ask > given the bridge throws > then false", async () => {
    await expect(
      askGoGoTrackNotificationPermission(
        detectorWith({
          requestNotificationPermission: async () => {
            throw new Error("no activity");
          },
        }),
        34,
      ),
    ).resolves.toBe(false);
  });
});
