import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DESIGN_MIX_PIECES } from "@mobile/design/designMix";
import { GUIDE_BAND_STOPS } from "@mobile/design/guide/guideTokens";
import {
  LAUNCH_GROUND,
  LAUNCH_MARK_WIDTH,
  LAUNCH_TIMING,
  LAUNCH_ZOOM_ORIGIN_X,
  launchRevealDurationMs,
  shouldShowLaunchReveal,
} from "@mobile/launch/launchRevealModel";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const appConfig = readFileSync(path.join(appRoot, "app.config.js"), "utf8");

function splashPluginBlock(): string {
  const start = appConfig.indexOf('"expo-splash-screen",');
  expect(start).toBeGreaterThan(-1);
  return appConfig.slice(start, appConfig.indexOf("],", start));
}

describe("launch screen option D", () => {
  it("given a native cold start with the piece on > then the overlay shows", () => {
    expect(shouldShowLaunchReveal({ alreadyShown: false, designMixOn: true, platform: "ios" })).toBe(true);
    expect(shouldShowLaunchReveal({ alreadyShown: false, designMixOn: true, platform: "android" })).toBe(true);
  });

  it("given the web, the piece off, or a second mount > then it never shows", () => {
    expect(shouldShowLaunchReveal({ alreadyShown: false, designMixOn: true, platform: "web" })).toBe(false);
    expect(shouldShowLaunchReveal({ alreadyShown: false, designMixOn: false, platform: "ios" })).toBe(false);
    expect(shouldShowLaunchReveal({ alreadyShown: true, designMixOn: true, platform: "ios" })).toBe(false);
  });

  it("given the flag list > then the piece exists, so every release lane keeps it off until turned on", () => {
    expect(DESIGN_MIX_PIECES).toContain("guideSplash");
  });

  it("given the reveal > then it stays inside the 1.2 s budget, and Reduce Motion is one 200 ms fade", () => {
    expect(launchRevealDurationMs(false)).toBeLessThanOrEqual(1200);
    expect(launchRevealDurationMs(true)).toBe(200);
    expect(LAUNCH_TIMING.readyCapMs).toBeLessThanOrEqual(6000);
  });

  it("given the native splash > then it is the band's middle stop under the same mark at the same width", () => {
    const block = splashPluginBlock();
    expect(LAUNCH_GROUND).toBe("#009D78");
    expect(GUIDE_BAND_STOPS.map(([, color]) => color)).toContain(LAUNCH_GROUND);
    expect(block).toContain(`backgroundColor: "${LAUNCH_GROUND}"`);
    expect(block).toContain('image: "./assets/splash-go-mark.png"');
    expect(block).toContain(`imageWidth: ${LAUNCH_MARK_WIDTH},`);
  });

  it("given the zoom > then it grows about the O's counter, right of the mark's centre", () => {
    // 223 px of the 1310 px asset, scaled to the on-screen width.
    expect(LAUNCH_ZOOM_ORIGIN_X).toBeCloseTo(33.2, 1);
  });
});

describe("React Native 0.88 style API", () => {
  it("given the app source > then nothing spreads StyleSheet.absoluteFillObject, which 0.88 removed", () => {
    // react-native-web still ships it, so render tests pass while the native view
    // silently loses `position: absolute` (the launch overlay collapsed to the bottom edge).
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== "__tests__") walk(full);
        } else if (/\.(ts|tsx)$/.test(name) && /StyleSheet\.absoluteFillObject\b/.test(readFileSync(full, "utf8").replace(/\/\/.*$/gm, ""))) {
          offenders.push(path.relative(appRoot, full));
        }
      }
    };
    walk(path.join(appRoot, "src"));
    walk(path.join(appRoot, "app"));
    expect(offenders).toEqual([]);
  });
});
