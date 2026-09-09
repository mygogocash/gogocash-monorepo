import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

type MobilePackageJson = {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  expo?: {
    install?: {
      exclude?: string[];
    };
  };
};

const require = createRequire(import.meta.url);
const packageJson = require("../../package.json") as MobilePackageJson;
const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const latestExpoRuntimeDependencies = [
  "@expo/metro-runtime",
  "expo",
  "expo-font",
  "expo-linking",
  "expo-router",
  "expo-secure-store",
  "expo-splash-screen",
  "expo-status-bar",
  "react",
  "react-dom",
  "react-native",
  "react-native-safe-area-context",
  "react-native-screens",
  "react-native-web",
] as const;

describe("mobile Expo SDK target", () => {
  it("expo sdk target > given latest stable Expo release > then mobile package targets SDK 57", () => {
    expect(packageJson.dependencies.expo).toMatch(/^\^?~?57\./);
    expect(packageJson.dependencies.react).toMatch(/^19\.2\./);
    expect(packageJson.dependencies["react-dom"]).toMatch(/^19\.2\./);
    expect(packageJson.dependencies["react-native"]).toMatch(/^0\.86\./);

    const unpinnedRuntimeDependencies = latestExpoRuntimeDependencies.filter(
      (dependencyName) => packageJson.dependencies[dependencyName] === "latest",
    );

    expect(unpinnedRuntimeDependencies).toEqual([]);
  });

  it("Expo SDK 57 compatibility > given native packages validated by this repo > then their compatibility pins stay fixed", () => {
    // 2026-08-12: sentry and safe-area-context record the PRE-bump, device-
    // validated line. The 0743c456 dependabot bump (which moved these plus
    // react-native 0.86.0->0.86.2) shipped a launch crash in Fabric's shadow
    // tree — EXC_BAD_ACCESS in ShadowNodeFamily::setParent — and safe-area-
    // context 5.8.1 rewrote RNCSafeAreaViewShadowNode's layout-adjust in the
    // same window. Both are exact pins (no tilde) so a lockfile regen cannot
    // drift them back into the crash window. Do not advance either without a
    // device-verified build; see PR #1715.
    expect(packageJson.dependencies["@sentry/react-native"]).toBe("7.11.0");
    expect(packageJson.dependencies["@shopify/flash-list"]).toBe("2.3.2");
    expect(packageJson.dependencies["react-native-safe-area-context"]).toBe(
      "5.8.0",
    );
    expect(packageJson.dependencies["react-native-screens"]).toBe("4.27.0");
    expect(packageJson.dependencies["react-native-svg"]).toBe("15.15.5");
    // 2026-08-25: npm-minor-patch moved worklets 0.11.4 -> 0.12.0. Reanimated
    // 4.5.3 peers `0.10.x - 0.11.x` and CocoaPods fails closed:
    //   [Reanimated] Your installed version of Worklets (0.12.0) is not
    //   compatible with installed version of Reanimated (4.5.3).
    // EAS production iOS 0.9.0 (25) `527f6c1f-0da3-49cb-9249-f33252e09a33`
    // died in INSTALL_PODS. Last green IPA used 0.11.4. Do not advance past
    // 0.11.x until Reanimated's peer range includes 0.12 and a production iOS
    // build finishes.
    expect(packageJson.dependencies["react-native-reanimated"]).toBe("4.5.3");
    expect(packageJson.dependencies["react-native-worklets"]).toBe("0.11.4");
    // 2026-09-03 (#2323): RNGMA resolves its Play Services Ads coordinate from
    // its OWN package.json (android/build.gradle:38), so nothing in this repo
    // can override it — the RNGMA version IS the lever. 16.4.0 moved that
    // coordinate 25.0.0 -> 25.4.0, whose AARs carry Kotlin metadata 2.3.0.
    // RN 0.86 pins Kotlin 2.1.20, and Kotlin reads metadata forward by exactly
    // one minor, so every Android release build died at
    // :react-native-google-mobile-ads:compileReleaseKotlin with "Module was
    // compiled with an incompatible version of Kotlin". 16.3.4 is the NEWEST
    // release still on 25.0.0 (16.3.2/16.3.3 share it; 16.4.0+ do not).
    //
    // This assertion is the load-bearing half of the freeze. 16.3.4 -> 16.5.0
    // is a MINOR, so it lands in the npm-minor-patch group; the matching
    // dependabot ignore is major+minor+patch because RNGMA PATCH releases have
    // moved the ads coordinate before (16.0.2 -> 24.6.0 vs 16.0.3 -> 24.9.0).
    // No PR check compiles Kotlin — .depot/workflows/native-android.yml is
    // workflow_dispatch only — so without this line the revert PR goes green.
    // Do not advance without an EAS Android build that FINISHED.
    expect(packageJson.dependencies["react-native-google-mobile-ads"]).toBe(
      "16.3.4",
    );

    const rootPackageJson = JSON.parse(
      fs.readFileSync(path.join(appRoot, "../../package.json"), "utf8"),
    ) as { devDependencies?: Record<string, string> };
    const lockfile = JSON.parse(
      fs.readFileSync(path.join(appRoot, "../../package-lock.json"), "utf8"),
    ) as { packages?: Record<string, { version?: string }> };
    // Reanimated's podspec `require('react-native-worklets/package.json')` from
    // the hoisted package, not from apps/app. A nested copy is invisible and
    // fails INSTALL_PODS with "package isn't installed".
    expect(rootPackageJson.devDependencies?.["react-native-worklets"]).toBe(
      "0.11.4",
    );
    expect(
      lockfile.packages?.["node_modules/react-native-worklets"]?.version,
    ).toBe("0.11.4");
    expect(
      lockfile.packages?.["apps/app/node_modules/react-native-worklets"],
    ).toBeUndefined();
  });

  it("Expo SDK 57 compatibility > given validated deviations from the bundled matrix > then Doctor does not propose incompatible downgrades", () => {
    expect(packageJson.expo?.install?.exclude).toEqual(
      expect.arrayContaining([
        "@shopify/flash-list",
        "react",
        "react-dom",
        "react-native-safe-area-context",
        "react-native-svg",
        "typescript",
      ]),
    );
    expect(packageJson.devDependencies.typescript).toBe("^7.0.2");
  });

  it("Expo SDK 57 Babel defaults > given no custom transforms > then the app uses Expo's implicit preset", () => {
    expect(packageJson.devDependencies["babel-preset-expo"]).toBeUndefined();
    expect(fs.existsSync(path.join(appRoot, "babel.config.js"))).toBe(false);
  });

  it("local Expo modules > given Expo re-exports the optional native-module loader > then app code does not depend on expo-modules-core directly", () => {
    expect(packageJson.dependencies["expo-modules-core"]).toBeUndefined();

    for (const modulePath of [
      "modules/facebook-deferred-initializer/index.ts",
      "modules/gototrack-detector/index.ts",
      "modules/gototrack-live-activity/index.ts",
      "modules/folding-feature/index.ts",
    ]) {
      const source = fs.readFileSync(path.join(appRoot, modulePath), "utf8");

      expect(source).toContain('from "expo"');
      expect(source).not.toContain('from "expo-modules-core"');
    }
  });
});
