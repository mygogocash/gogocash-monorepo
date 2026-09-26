import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * CI never compiles this Kotlin (the Android Gradle build is dispatch-only), so
 * the secure-window bridge is pinned by source strings, like play-integrity.
 */
const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");
const moduleRoot = resolve(mobileRoot, "modules/secure-window");
const kotlinPath =
  "android/src/main/java/co/gogocash/securewindow/SecureWindowModule.kt";

function readModuleFile(relativePath: string): string {
  return readFileSync(resolve(moduleRoot, relativePath), "utf8");
}

describe("secure-window native module layout", () => {
  it("mirrors the other local Android modules file for file", () => {
    for (const relativePath of [
      "expo-module.config.json",
      "package.json",
      "index.ts",
      "secureWindowFocus.ts",
      "useSecureWindow.ts",
      "android/build.gradle",
      "android/src/main/AndroidManifest.xml",
      kotlinPath,
    ]) {
      expect(
        existsSync(resolve(moduleRoot, relativePath)),
        `${relativePath} is missing`,
      ).toBe(true);
    }
  });

  it("registers the Android-only co.gogocash.securewindow module", () => {
    const config = JSON.parse(readModuleFile("expo-module.config.json")) as {
      android?: { modules?: string[] };
      platforms?: string[];
    };
    expect(config.platforms).toEqual(["android"]);
    expect(config.android?.modules).toEqual([
      "co.gogocash.securewindow.SecureWindowModule",
    ]);
    const pkg = JSON.parse(readModuleFile("package.json")) as {
      main?: string;
      private?: boolean;
    };
    expect(pkg.main).toBe("index.ts");
    expect(pkg.private).toBe(true);
    expect(readModuleFile("android/build.gradle")).toContain(
      'namespace "co.gogocash.securewindow"',
    );
  });

  it("declares only the normal HIDE_OVERLAY_WINDOWS permission", () => {
    const manifest = readModuleFile("android/src/main/AndroidManifest.xml");
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.HIDE_OVERLAY_WINDOWS" />',
    );
    expect(manifest.match(/<uses-permission/g) ?? []).toHaveLength(1);
    expect(manifest).not.toMatch(/<(service|receiver|activity|provider)/);
  });

  it("is kept by R8 like the other GoGoCash bridges", () => {
    expect(readFileSync(resolve(mobileRoot, "proguard-rules.extra.pro"), "utf8")).toContain(
      "-keep class co.gogocash.securewindow.** { *; }",
    );
  });
});

describe("secure-window Kotlin bridge", () => {
  const source = readModuleFile(kotlinPath);

  it("exposes enable and disable on the main queue", () => {
    expect(source).toContain("package co.gogocash.securewindow");
    expect(source).toContain('Name("SecureWindow")');
    expect(source).toMatch(/AsyncFunction\("enable"\) \{[\s\S]*?\}\.runOnQueue\(Queues\.MAIN\)/);
    expect(source).toMatch(/AsyncFunction\("disable"\) \{[\s\S]*?\}\.runOnQueue\(Queues\.MAIN\)/);
    expect(source).toContain("appContext.currentActivity");
  });

  it("filters obscured touches, hides overlays on API 31+ and marks the window sensitive on API 34+", () => {
    expect(source).toContain("decorView.filterTouchesWhenObscured = true");
    expect(source).toMatch(
      /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S\) \{\s*window\.setHideOverlayWindows\(true\)/,
    );
    expect(source).toMatch(
      /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.UPSIDE_DOWN_CAKE\) \{[\s\S]*?decorView\.setAccessibilityDataSensitive\(View\.ACCESSIBILITY_DATA_SENSITIVE_YES\)/,
    );
  });

  function functionBody(name: string): string {
    const match = source.match(
      new RegExp(`private fun ${name}\\(\\) \\{([\\s\\S]*?)\\n  \\}\\n`),
    );
    expect(match, `${name}() not found`).not.toBeNull();
    return match?.[1] ?? "";
  }

  it("reverts every protection on disable, on the window it protected", () => {
    const disableBody = functionBody("disable");
    expect(disableBody).toContain("window.setHideOverlayWindows(false)");
    // Nothing else in the app sets these on the decorView, so disable() returns
    // them to the platform defaults instead of trusting a value read back
    // later (a leftover from an instance that was torn down mid-screen).
    expect(disableBody).toContain("decorView.filterTouchesWhenObscured = false");
    expect(source).not.toContain("previousFilterTouches");
    // filterTouchesWhenObscured already makes isAccessibilityDataSensitive read
    // true under AUTO, so the read-back cannot tell whether enable() changed the
    // mode. disable() always returns the window to AUTO on API 34+.
    expect(disableBody).toMatch(
      /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.UPSIDE_DOWN_CAKE\) \{\s*decorView\.setAccessibilityDataSensitive\(View\.ACCESSIBILITY_DATA_SENSITIVE_AUTO\)/,
    );
    expect(source).not.toContain("decorView.isAccessibilityDataSensitive");
    expect(source).not.toContain("restoreAccessibilityDataSensitive");
    expect(source).not.toContain("getAccessibilityDataSensitive");
    expect(source).toContain("WeakReference");
  });

  it("reverts the protections on the UI thread when the module is destroyed", () => {
    // A JS reload tears down the AppContext without running the JS focus
    // cleanup, and cancels the module's main queue, so OnDestroy posts the
    // revert to the protected Activity's UI thread itself.
    expect(source).toMatch(
      /OnDestroy \{[\s\S]*?securedActivity\?\.get\(\)\?\.runOnUiThread \{\s*disable\(\)\s*\}[\s\S]*?\n    \}/,
    );
  });
});

describe("secure-window JS entry points", () => {
  it("resolves the bridge through Expo's optional loader", () => {
    const index = readModuleFile("index.ts");
    expect(index).toContain('import { requireOptionalNativeModule } from "expo";');
    expect(index).toContain('requireOptionalNativeModule<SecureWindowModule>("SecureWindow")');
  });

  it("keeps the hook free of a static native import so web, iOS and tests never load it", () => {
    const hook = readModuleFile("useSecureWindow.ts");
    expect(hook).toContain('import { useFocusEffect } from "expo-router";');
    expect(hook).not.toMatch(/^import [^t].*from "\.\/index"/m);
    expect(hook).toContain('require("./index")');
    expect(readModuleFile("secureWindowFocus.ts")).not.toMatch(/from "(expo|react-native)"/);
  });
});

describe("secure-window screen wiring", () => {
  for (const screen of [
    "src/screens/CustomerMoneyActionScreen.tsx",
    "src/screens/CustomerAuthScreen.tsx",
    "src/screens/CustomerProfilePhoneScreen.tsx",
    "src/screens/CustomerMyCashbackSignInScreen.tsx",
    "src/screens/CustomerProfileLinkEmailScreen.tsx",
  ]) {
    it(`${screen} protects its window while focused`, () => {
      const source = readFileSync(resolve(mobileRoot, screen), "utf8");
      expect(source).toContain(
        'import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";',
      );
      expect(source).toMatch(/\n\s+useSecureWindow\(\);\n/);
    });
  }
});
