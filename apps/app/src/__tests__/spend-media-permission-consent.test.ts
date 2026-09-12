import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { mapImagePickerPermissionToPeek } from "@mobile/spend/peekSpendMediaPermission";
import { spendMediaPermissionCopy } from "@mobile/spend/spendMediaPermissionCopy";

describe("peekSpendMediaPermission mapping", () => {
  it.each([
    ["granted", "granted"],
    ["limited", "granted"],
    ["denied", "denied"],
    ["undetermined", "undetermined"],
  ] as const)("maps image-picker status %s → %s", (input, expected) => {
    expect(mapImagePickerPermissionToPeek(input)).toBe(expected);
  });
});

describe("spend media permission copy i18n (#2651)", () => {
  it("resolves primer title/body in th and vi via overlay", () => {
    expect(translateCopy(spendMediaPermissionCopy.primerTitle, "th")).not.toBe(
      spendMediaPermissionCopy.primerTitle,
    );
    expect(translateCopy(spendMediaPermissionCopy.primerTitle, "vi")).not.toBe(
      spendMediaPermissionCopy.primerTitle,
    );
    expect(translateCopy(spendMediaPermissionCopy.primerBody, "th")).not.toBe(
      spendMediaPermissionCopy.primerBody,
    );
    expect(translateCopy(spendMediaPermissionCopy.deniedBody, "th")).not.toBe(
      spendMediaPermissionCopy.deniedBody,
    );
  });

  it("reuses existing chrome CTAs without orphaning translations", () => {
    expect(translateCopy(spendMediaPermissionCopy.primerNotNow, "th")).toBe(
      "ไว้ภายหลัง",
    );
    expect(translateCopy(spendMediaPermissionCopy.openSettings, "th")).toBe(
      "เปิดการตั้งค่า",
    );
    expect(
      translateCopy(spendMediaPermissionCopy.primerContinue, "th"),
    ).not.toBe(spendMediaPermissionCopy.primerContinue);
  });
});

describe("spend media permission cold-start + wiring contract (#2651)", () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const mobileRoot = resolve(testDir, "../..");

  function read(relativePath: string) {
    return readFileSync(resolve(mobileRoot, relativePath), "utf8");
  }

  it("root layout never primes camera/photos on launch", () => {
    const layout = read("app/_layout.tsx");
    expect(layout).not.toContain("SpendMediaPermissionPrimer");
    expect(layout).not.toContain("peekSpendMediaPermissionStatus");
    expect(layout).not.toContain("requestCameraPermissionsAsync");
    expect(layout).not.toContain("requestMediaLibraryPermissionsAsync");
  });

  it("Spend screen wires primer + Open Settings + AppState resume", () => {
    const front = read("src/screens/CustomerSpendScreen.tsx");
    expect(front).toContain("SpendMediaPermissionPrimer");
    expect(front).toContain("peekSpendMediaPermissionStatus");
    expect(front).toContain("openAppSettings()");
    expect(front).toContain("spendMediaPermissionCopy.openSettings");
    expect(front).toContain('AppState.addEventListener("change"');
    expect(front).toContain("trackSpendMediaOpenSettings");
    expect(front).toContain("source: slipMediaDeniedSource");
    // Files path stays available when media is denied.
    expect(front).toContain('from === "files"');
    expect(front).toContain("pickSpendSlipPhoto");
  });

  it("image-picker stays images-only with mic plugin off", () => {
    const picker = read("src/spend/pickSpendImportFile.ts");
    const config = read("app.config.js");
    expect(picker).toContain('mediaTypes: ["images"]');
    expect(picker).not.toContain("microphone");
    expect(config).toContain("microphonePermission: false");
  });
});
