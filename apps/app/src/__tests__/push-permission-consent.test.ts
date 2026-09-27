import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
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

/*
 * Policy (Welcome & Get started D7, owner 2026-09-27): the OS push dialog is
 * reached from exactly two places, each behind an in-app primer the member
 * answered first: the Account Settings toggle, and "Turn on" on the first
 * click-out pre-prompt. Nothing asks at launch or on its own.
 */
describe("push permission request sites (D7)", () => {
  const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "__tests__" || entry.name === "test-support"
          ? []
          : sourceFiles(full);
      }
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
        ? [full]
        : [];
    });
  }

  it("only Account Settings and the first click-out pre-prompt request OS permission", () => {
    const callers = sourceFiles(srcRoot)
      .filter((file) =>
        /requestCurrentPlatformPushRegistration\(/.test(readFileSync(file, "utf8")),
      )
      .map((file) => relative(srcRoot, file).split(sep).join("/"))
      // The platform split files define it; they do not call it.
      .filter((file) => !file.startsWith("push/pushRegistration"))
      .sort();
    expect(callers).toEqual([
      "push/v2/PushPrePromptSheet.tsx",
      "screens/CustomerAccountSettingsScreen.tsx",
    ]);
  });

  it("the pre-prompt asks the OS only from its Turn on handler", () => {
    const sheet = readFileSync(join(srcRoot, "push/v2/PushPrePromptSheet.tsx"), "utf8");
    const turnOn = sheet.indexOf("const onTurnOn = useCallback(");
    const request = sheet.indexOf("requestCurrentPlatformPushRegistration(");
    const handlerEnd = sheet.indexOf("}, []);", turnOn);
    expect(turnOn).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(turnOn);
    expect(request).toBeLessThan(handlerEnd);
    // Exactly one call site in the file (the import is not a call).
    expect(sheet.match(/requestCurrentPlatformPushRegistration\(/g)).toHaveLength(1);
  });
});
