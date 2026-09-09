import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");

const liveActivitySwift = readFileSync(
  resolve(
    mobileRoot,
    "modules/gototrack-live-activity/ios/GototrackLiveActivityModule.swift",
  ),
  "utf8",
);
const liveActivityJs = readFileSync(
  resolve(mobileRoot, "modules/gototrack-live-activity/index.ts"),
  "utf8",
);
const detectorKt = readFileSync(
  resolve(
    mobileRoot,
    "modules/gototrack-detector/android/src/main/java/co/gogocash/gototrack/GototrackDetectorModule.kt",
  ),
  "utf8",
);
const facebookKt = readFileSync(
  resolve(
    mobileRoot,
    "modules/facebook-deferred-initializer/android/src/main/java/co/gogocash/facebook/FacebookDeferredInitializerModule.kt",
  ),
  "utf8",
);

describe("GoGoTrack Live Activity Expo Modules 2.0", () => {
  it("iOS module registers JS name GototrackLiveActivity via @ExpoModule", () => {
    expect(liveActivitySwift).toMatch(
      /@ExpoModule\(\s*"GototrackLiveActivity"\s*\)/,
    );
    expect(liveActivityJs).toContain('"GototrackLiveActivity"');
  });

  it("iOS methods are @JS, not ModuleDefinition", () => {
    expect(liveActivitySwift).toMatch(/@JS[\s\S]*func startActivationPrompt/);
    expect(liveActivitySwift).toMatch(/@JS[\s\S]*func endActivationPrompt/);
    expect(liveActivitySwift).toMatch(/@JS[\s\S]*func updateActivationPrompt/);
    expect(liveActivitySwift).not.toMatch(
      /func definition\(\)\s*->\s*ModuleDefinition/,
    );
    expect(liveActivitySwift).not.toContain('Name("GototrackLiveActivity")');
  });

  it("Android detector and Facebook initializer stay on Modules 1.0", () => {
    expect(detectorKt).toContain("ModuleDefinition");
    expect(detectorKt).toContain('Name("GototrackDetector")');
    expect(facebookKt).toContain("ModuleDefinition");
    expect(facebookKt).toContain('Name("FacebookDeferredInitializer")');
  });
});
