import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * The native splash and AppLaunchScreen are one continuous surface: the native
 * frame is painted from app.config.js and the attribution plugin, the React
 * frame from the palette. If either side is retuned alone, the handoff shows a
 * colour step. Native changes need an EAS build; this keeps the two in lockstep.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relative: string) =>
  fs.readFileSync(path.join(mobileRoot, relative), "utf8");

const config = read("app.config.js");
const plugin = read("plugins/withLaunchAttribution.js");
const splashStart = config.indexOf('"expo-splash-screen"');
const splashBlock = config.slice(splashStart, config.indexOf("],", splashStart));

describe("native launch contract", () => {
  it("given the splash config > then it is the light launch in both OS modes, matching the React launch screen", () => {
    expect(splashStart).toBeGreaterThan(-1);
    expect(splashBlock).toContain(`backgroundColor: "${lightColors.white}"`);
    // Day mode is the default: a dark-mode phone gets the same white splash and
    // light artwork instead of a #0F1110 frame before JS.
    expect(splashBlock).toContain(
      `dark: { backgroundColor: "${lightColors.white}", image: "./assets/splash.png" }`,
    );
    expect(splashBlock).not.toContain(darkColors.background);
    expect(splashBlock).toContain('image: "./assets/splash.png"');
    expect(splashBlock).toContain("imageWidth: 96");
  });

  it("given the app appearance > then iOS keeps following the OS so the in-app System choice still works", () => {
    // Forcing "light" here would pin UIUserInterfaceStyle and break System/Dark
    // on iOS; the light default lives in the theme preference instead.
    expect(config).toContain('userInterfaceStyle: "automatic"');
    expect(config).not.toContain('userInterfaceStyle: "light"');
  });

  it("given the plugin list > then the attribution plugin runs after Expo's splash plugin rewrites the theme", () => {
    const pluginIndex = config.indexOf('"./plugins/withLaunchAttribution"');
    expect(pluginIndex).toBeGreaterThan(splashStart);
  });

  it("given the native footer colours > then both OS modes use the light palette's primaryDark on the white ground", () => {
    expect(plugin).toContain(`["values", "${lightColors.primaryDark}"]`);
    expect(plugin).toContain(`["values-night", "${lightColors.primaryDark}"]`);
    expect(plugin).not.toContain(darkColors.primaryDark);
  });

  it("given the React launch screen > then native is always light like the native splash; only web follows a synchronously stored choice", () => {
    const screen = read("src/components/AppLaunchScreen.tsx");
    // The OS scheme no longer drives the launch: day mode is the default.
    expect(screen).not.toContain("useColorScheme");
    expect(screen).toContain(
      'const dark = Platform.OS === "web" && resolved === "dark";',
    );
    // Mirrors the Android 12+ branding view box (200x80dp, 60dp from the bottom).
    expect(screen).toMatch(/bottom: 60,\s+width: 200,\s+height: 80,/);
  });
});
