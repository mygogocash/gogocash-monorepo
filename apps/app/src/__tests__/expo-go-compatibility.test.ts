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
  it("expo sdk target > given SDK 58 stable > then mobile package targets Expo 58 / RN 0.88", () => {
    // 2026-10-18: off the SDK 58 preview onto stable `expo@58.0.7`, the newest
    // release the repo's seven-day npm hold (.npmrc min-release-age) allowed.
    // RN 0.88 needs React 19.3, so every workspace moved with it (one React).
    // 2026-11-01 (#5161): `expo@58.0.22` and RN 0.88.1, installed under a
    // one-time min-release-age exception the founder approved for Dependabot
    // alert 180.
    expect(packageJson.dependencies.expo).toMatch(/^~58\.0\.\d+$/);
    expect(packageJson.dependencies.react).toMatch(/^19\.3\./);
    expect(packageJson.dependencies["react-dom"]).toMatch(/^19\.3\./);
    expect(packageJson.dependencies["react-native"]).toMatch(/^0\.88\./);

    const unpinnedRuntimeDependencies = latestExpoRuntimeDependencies.filter(
      (dependencyName) => packageJson.dependencies[dependencyName] === "latest",
    );

    expect(unpinnedRuntimeDependencies).toEqual([]);
  });

  it("Expo SDK 58 compatibility > given native packages aligned to the 58 matrix > then their pins stay fixed", () => {
    // 2026-09-16: SDK 58 beta (`expo@58.0.0-preview.2`) moves RN to 0.88.0-rc.0.
    // The 57-era exact pins (safe-area 5.8.0 / worklets 0.11.4 / reanimated
    // 4.5.3) were the last device-validated line after the Fabric
    // ShadowNodeFamily crash (#1715) and the INSTALL_PODS worklets mismatch.
    // They are incompatible with RN 0.88. New pins follow Expo's bundled
    // matrix. Do not advance again without a device-verified native build.
    // 2026-10-18: Expo 58.0.7's matrix (RN 0.88.0-rc.4). @sentry/react-native
    // 7.11's iOS pod did not compile on RN 0.88 (React/RCTTextView.h); 8.28
    // builds and runs on the iOS simulator with the pod included.
    // 2026-11-01 (#5161): on Expo 58.0.22 and RN 0.88.1, reanimated 4.7.0,
    // safe-area-context 5.9.1 and svg 15.15.5 stay on the 58.0.7 matrix, below
    // the 58.0.22 one (reanimated 4.7.1, safe-area-context 5.10.1, svg
    // 15.16.0), and expo-sdk-alignment.json holds them.
    // 2026-11-07 (#5161): screens 4.28.0 -> 4.30.1, the 58.0.22 matrix, with
    // expo-router 58.0.29 (which depends on ^4.30.1), inside 1.0.13 and before
    // any 1.0.13 release binary. The root devDependency below moves with this
    // pin. Its device check on iOS and Android was the
    // react-native-screens-4.30.1-device proof in expo-sdk-alignment.json; it
    // is recorded on #5161 and its entry deleted. The next screens move adds
    // its own proof entry.
    expect(packageJson.dependencies["@sentry/react-native"]).toBe("~8.28.0");
    expect(packageJson.dependencies["@shopify/flash-list"]).toBe("2.3.2");
    expect(packageJson.dependencies["react-native-safe-area-context"]).toBe(
      "~5.9.1",
    );
    expect(packageJson.dependencies["react-native-screens"]).toBe("~4.30.1");
    expect(packageJson.dependencies["react-native-svg"]).toBe("15.15.5");
    expect(packageJson.dependencies["react-native-reanimated"]).toBe("4.7.0");
    expect(packageJson.dependencies["react-native-worklets"]).toBe("0.13.0");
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
      "0.13.0",
    );
    expect(
      lockfile.packages?.["node_modules/react-native-worklets"]?.version,
    ).toBe("0.13.0");
    expect(
      lockfile.packages?.["apps/app/node_modules/react-native-worklets"],
    ).toBeUndefined();
    // The root pins screens so npm workspaces hoist exactly one native copy:
    // expo-router asks for ^4.30.1 and would otherwise hoist its own pick next
    // to the app's, and autolinking links only one of them.
    expect(rootPackageJson.devDependencies?.["react-native-screens"]).toBe(
      "4.30.1",
    );
    expect(
      lockfile.packages?.["node_modules/react-native-screens"]?.version,
    ).toBe("4.30.1");
    expect(
      lockfile.packages?.["apps/app/node_modules/react-native-screens"],
    ).toBeUndefined();
  });

  it("Expo SDK 58 compatibility > given validated deviations from the bundled matrix > then Doctor does not propose incompatible downgrades", () => {
    expect(packageJson.expo?.install?.exclude).toEqual([
      "@shopify/flash-list",
      "react",
      "react-dom",
      "react-native-svg",
      "typescript",
    ]);
    expect(packageJson.devDependencies.typescript).toBe("^7.0.2");
  });

  it("Expo SDK 58 TypeScript > given Vite oxc cannot load ${configDir} excludes > then the shared RN tsconfig inlines Expo base options", () => {
    const sharedRnTsconfig = JSON.parse(
      fs.readFileSync(
        path.join(appRoot, "../../packages/tsconfig/react-native.json"),
        "utf8",
      ),
    ) as {
      extends?: string;
      compilerOptions?: { customConditions?: string[] };
    };

    expect(sharedRnTsconfig.extends).toBeUndefined();
    expect(sharedRnTsconfig.compilerOptions?.customConditions).toEqual([
      "react-native",
      "react-native-legacy-deep-imports",
    ]);
  });

  it("Expo SDK 58 Babel defaults > given no custom transforms > then the app uses Expo's implicit preset", () => {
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
      "modules/play-integrity/index.ts",
      "modules/secure-window/index.ts",
    ]) {
      const source = fs.readFileSync(path.join(appRoot, modulePath), "utf8");

      expect(source).toContain('from "expo"');
      expect(source).not.toContain('from "expo-modules-core"');
    }
  });
});
