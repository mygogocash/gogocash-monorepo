import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { areLaunchFontsReady } from "@mobile/theme/fontLaunchGate";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/*
 * expo-font 58 (SDK 58, #2754) waits on `document.fonts.load()` per family.
 * WebKit rebuilds the injected stylesheet's faces on every appended
 * @font-face, orphaning every earlier load promise, so all but the last
 * family wait out the loader's 12 s timeout. Every Safari and iOS visit sat on
 * the launch skeleton for ~12 s before any route mounted or fetched.
 */
describe("launch font gate", () => {
  const pending = { loaded: false, error: null };

  it("areLaunchFontsReady > given web and a font load still pending > then fonts do not hold the launch", () => {
    expect(areLaunchFontsReady({ platform: "web", ...pending })).toBe(true);
  });

  it("areLaunchFontsReady > given native and a font load still pending > then the launch screen holds", () => {
    expect(areLaunchFontsReady({ platform: "ios", ...pending })).toBe(false);
    expect(areLaunchFontsReady({ platform: "android", ...pending })).toBe(false);
  });

  it("areLaunchFontsReady > given native and fonts loaded or failed > then the launch proceeds", () => {
    expect(areLaunchFontsReady({ platform: "ios", loaded: true, error: null })).toBe(true);
    expect(
      areLaunchFontsReady({ platform: "android", loaded: false, error: new Error("ERR_DOWNLOAD") }),
    ).toBe(true);
  });

  it("AppProviders > given the launch gate > then fontsReady comes from areLaunchFontsReady with Platform.OS", () => {
    const providers = fs.readFileSync(
      path.join(mobileRoot, "src/providers/AppProviders.tsx"),
      "utf8",
    );
    expect(providers).toMatch(
      /const fontsReady = areLaunchFontsReady\(\{\s*platform: Platform\.OS,\s*loaded: fontsLoaded,\s*error: fontError,\s*\}\);/,
    );
  });
});
