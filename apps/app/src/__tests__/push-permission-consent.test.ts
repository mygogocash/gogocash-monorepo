import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  mapNativePermissionToPeek,
  mapWebNotificationPermissionToPeek,
} from "@mobile/push/peekPushPermission";
import { pushPermissionCopy } from "@mobile/push/pushPermissionCopy";

describe("peekPushPermission mapping", () => {
  it.each([
    ["granted", "granted"],
    ["denied", "denied"],
    ["undetermined", "undetermined"],
    ["provisional", "undetermined"],
  ] as const)("maps native status %s → %s", (input, expected) => {
    expect(mapNativePermissionToPeek(input)).toBe(expected);
  });

  it.each([
    ["granted", "granted"],
    ["denied", "denied"],
    ["default", "undetermined"],
    [undefined, "unsupported"],
    ["", "unsupported"],
  ] as const)("maps web Notification.permission %s → %s", (input, expected) => {
    expect(mapWebNotificationPermissionToPeek(input)).toBe(expected);
  });
});

describe("push permission copy i18n (#2650)", () => {
  it("resolves primer title/body in th and vi via overlay", () => {
    expect(translateCopy(pushPermissionCopy.primerTitle, "th")).not.toBe(
      pushPermissionCopy.primerTitle,
    );
    expect(translateCopy(pushPermissionCopy.primerTitle, "vi")).not.toBe(
      pushPermissionCopy.primerTitle,
    );
    expect(translateCopy(pushPermissionCopy.primerBody, "th")).not.toBe(
      pushPermissionCopy.primerBody,
    );
    expect(translateCopy(pushPermissionCopy.primerBody, "vi")).not.toBe(
      pushPermissionCopy.primerBody,
    );
  });

  it("reuses existing chrome CTAs without orphaning translations", () => {
    expect(translateCopy(pushPermissionCopy.primerNotNow, "th")).toBe(
      "ไว้ภายหลัง",
    );
    expect(translateCopy(pushPermissionCopy.openSettings, "th")).toBe(
      "เปิดการตั้งค่า",
    );
    expect(translateCopy(pushPermissionCopy.primerContinue, "th")).not.toBe(
      pushPermissionCopy.primerContinue,
    );
  });
});

describe("push permission cold-start contract (#2650)", () => {
  it("root layout still never enables push on launch", () => {
    const layout = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../app/_layout.tsx"),
      "utf8",
    );
    expect(layout).not.toContain("enableNativePushNotifications");
    expect(layout).not.toContain("enableWebPushNotifications");
    expect(layout).not.toContain("peekCurrentPlatformPushPermissionStatus");
    expect(layout).not.toContain("PushPermissionPrimer");
  });
});
