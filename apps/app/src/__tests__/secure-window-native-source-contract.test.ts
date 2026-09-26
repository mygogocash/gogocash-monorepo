import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const OBSCURED_TOUCH_NOTICE = "Turn off screen filter or overlay apps to continue.";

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

/*
 * On Android 7-11 a screen-filter or other overlay app marks every touch
 * obscured, and filterTouchesWhenObscured drops it without a word. The bridge
 * keeps the protection but tells JS, so the screen can explain the dead taps.
 */
describe("secure-window obscured-touch notice", () => {
  const source = readModuleFile(kotlinPath);

  function functionBody(name: string, params = ""): string {
    const match = source.match(
      new RegExp(`private fun ${name}\\(${params}\\) \\{([\\s\\S]*?)\\n  \\}\\n`),
    );
    expect(match, `${name}() not found`).not.toBeNull();
    return match?.[1] ?? "";
  }

  function wrapperClass(): string {
    const match = source.match(
      /\nclass ObscuredTouchCallback\(([\s\S]*?)\n\}\n/,
    );
    expect(match, "ObscuredTouchCallback not found").not.toBeNull();
    return match?.[1] ?? "";
  }

  it("declares the onObscuredTouch event in the module definition", () => {
    expect(source).toMatch(
      /ModuleDefinition \{[\s\S]*?Name\("SecureWindow"\)[\s\S]*?Events\("onObscuredTouch"\)/,
    );
    expect(source).toContain('sendEvent("onObscuredTouch")');
  });

  it("wraps the window callback with one that delegates every Window.Callback method", () => {
    const wrapper = wrapperClass();
    // Kotlin interface delegation forwards every abstract method, so a new
    // platform method can never silently stop reaching the Activity.
    expect(wrapper).toMatch(/val original: Window\.Callback,[\s\S]*?\) : Window\.Callback by original \{/);
    // Java default methods are forwarded explicitly, not left to the defaults.
    expect(wrapper).toMatch(
      /override fun onProvideKeyboardShortcuts\([\s\S]*?\) \{\s*original\.onProvideKeyboardShortcuts\(data, menu, deviceId\)/,
    );
    expect(wrapper).toMatch(
      /override fun onPointerCaptureChanged\(hasCapture: Boolean\) \{\s*if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.O\) \{\s*original\.onPointerCaptureChanged\(hasCapture\)/,
    );
  });

  it("reports only the touches the framework drops, and still lets the framework handle them", () => {
    const wrapper = wrapperClass();
    const dispatch = wrapper.match(
      /override fun dispatchTouchEvent\(event: MotionEvent\?\): Boolean \{([\s\S]*?)\n  \}\n/,
    );
    expect(dispatch, "dispatchTouchEvent override not found").not.toBeNull();
    const body = dispatch?.[1] ?? "";
    // View.onFilterTouchEventForSecurity drops exactly FLAG_WINDOW_IS_OBSCURED.
    // A partially obscured touch is delivered, so it must not raise the notice.
    expect(body).toContain("event.actionMasked == MotionEvent.ACTION_DOWN");
    expect(body).toContain("event.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0");
    expect(source).not.toMatch(/MotionEvent\.FLAG_WINDOW_IS_PARTIALLY_OBSCURED/);
    // Never consume the event here: filterTouchesWhenObscured decides.
    expect(body).toMatch(/return original\.dispatchTouchEvent\(event\)\s*$/);
  });

  it("throttles the event to at most one per 3 s on a monotonic clock", () => {
    expect(source).toContain("internal const val OBSCURED_TOUCH_NOTICE_INTERVAL_MS = 3_000L");
    const wrapper = wrapperClass();
    expect(wrapper).toContain("SystemClock.uptimeMillis()");
    expect(wrapper).toMatch(/< OBSCURED_TOUCH_NOTICE_INTERVAL_MS\) return/);
  });

  it("installs the wrapper in enable() after the Activity is recorded", () => {
    const enableBody = functionBody("enable");
    const recorded = enableBody.indexOf("securedActivity = WeakReference(activity)");
    const installed = enableBody.indexOf("installObscuredTouchNotice(window)");
    expect(recorded).toBeGreaterThanOrEqual(0);
    expect(installed).toBeGreaterThan(recorded);
    const installBody = functionBody("installObscuredTouchNotice", "window: Window");
    expect(installBody).toContain("window.callback = wrapper");
  });

  it("restores the original callback only while the window still holds ours", () => {
    const disableBody = functionBody("disable");
    // Another library may wrap the callback after us; replacing its wrapper
    // would drop it from the chain. Detach first so ours goes quiet either way.
    const detached = disableBody.indexOf("wrapper?.detach()");
    const windowGuard = disableBody.indexOf("val window = activity?.window ?: return");
    expect(detached).toBeGreaterThanOrEqual(0);
    expect(detached).toBeLessThan(windowGuard);
    expect(disableBody).toMatch(
      /if \(wrapper != null && window\.callback === wrapper\) \{\s*window\.callback = wrapper\.original\s*\}/,
    );
    // OnDestroy reverts through disable(), so it restores the callback too.
    expect(source).toMatch(/OnDestroy \{[\s\S]*?runOnUiThread \{\s*disable\(\)\s*\}/);
  });

  it("never lets a failed notice break touch dispatch", () => {
    const notifyBody = functionBody("notifyObscuredTouch");
    expect(notifyBody).toMatch(/try \{\s*sendEvent\("onObscuredTouch"\)\s*\} catch \(error: Exception\) \{/);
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

  it("explains a dropped touch with localized copy through the app toast", () => {
    const hook = readModuleFile("useSecureWindow.ts");
    expect(hook).toContain(`tc("${OBSCURED_TOUCH_NOTICE}")`);
    expect(hook).toContain('import { ToastContext } from "@mobile/hooks/useToast";');
    expect(translateCopy(OBSCURED_TOUCH_NOTICE, "th")).toBe(
      "ปิดแอปกรองแสงหน้าจอหรือแอปที่แสดงทับแอปอื่นเพื่อดำเนินการต่อ",
    );
    expect(translateCopy(OBSCURED_TOUCH_NOTICE, "vi")).toBe(
      "Hãy tắt ứng dụng lọc màn hình hoặc ứng dụng hiển thị trên các ứng dụng khác để tiếp tục.",
    );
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
