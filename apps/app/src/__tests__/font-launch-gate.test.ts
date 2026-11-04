import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as webFonts from "@mobile/theme/appFonts.web";
import { areLaunchFontsReady } from "@mobile/theme/fontLaunchGate";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/*
 * expo-font 58 (SDK 58, #2754) waits on `document.fonts.load()` per family.
 * WebKit rebuilds the injected stylesheet's faces on every appended
 * @font-face, orphaning every earlier load promise, so all but the last
 * family wait out the loader's 12 s timeout. Every Safari and iOS visit sat on
 * the launch skeleton for ~12 s before any route mounted or fetched (#2897).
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

/*
 * #3929: web downloaded 11 static TTFs (DM Sans 400–900, Anuphan 400–700) that
 * no web style draws with. Web text asks for "DM Sans" or Anuphan by weight,
 * and the Google Fonts stylesheet in public/index.html serves both families.
 */
describe("web runtime fonts", () => {
  it("appFonts.web > given a web build > then it registers no font files", () => {
    expect(webFonts.gogoCashRuntimeFonts).toEqual({});
    expect(webFonts.designMixOnlyFonts).toEqual({});
  });

  it("appFonts.web > given the native map > then it exports the same names, so the providers import either", () => {
    // Read, not imported: the native map pulls expo-font's native module.
    const nativeSource = fs.readFileSync(path.join(mobileRoot, "src/theme/appFonts.ts"), "utf8");
    const nativeNames = [...nativeSource.matchAll(/^export const (\w+)/gm)].map((match) => match[1]);
    expect(nativeNames.length).toBeGreaterThan(0);
    expect(Object.keys(webFonts).sort()).toEqual(nativeNames.sort());
  });

  it("index.html > given the web families > then the stylesheet serves every weight native registers", () => {
    const html = fs.readFileSync(path.join(mobileRoot, "public/index.html"), "utf8");
    expect(html).toContain("family=Anuphan:wght@400;500;600;700");
    expect(html).toContain("family=DM+Sans:wght@400;500;600;700;800;900");
  });
});
