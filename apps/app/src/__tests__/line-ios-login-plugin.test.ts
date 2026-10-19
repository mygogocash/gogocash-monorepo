import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isFirebaseAuthCallbackUrl, isLineSdkCallbackUrl } from "@mobile/auth/nativeAuthCallbackUrl";

import { redirectSystemPath } from "../../app/+native-intent";

// Plain CJS config plugin — imported directly so the rewrite is testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withLineIosLogin.js");

// The Expo 58 template AppDelegate, inline (scene life cycle: no open-URL override).
const EXPO_58_APP_DELEGATE = `internal import Expo
import FirebaseCore
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
}
`;

describe("iOS LINE Login config plugin", () => {
  it("given the app's URL types > then it adds the line3rdp scheme and the lineauth2 query once", () => {
    const plist = {
      CFBundleURLTypes: [{ CFBundleURLSchemes: ["gogocash", "co.gogocash.app"] }],
    };
    const once = plugin.addLineUrlScheme(plist);
    const twice = plugin.addLineUrlScheme(once);

    expect(twice.CFBundleURLTypes).toEqual([
      { CFBundleURLSchemes: ["gogocash", "co.gogocash.app"] },
      { CFBundleURLSchemes: ["line3rdp.$(PRODUCT_BUNDLE_IDENTIFIER)"] },
    ]);
    expect(twice.LSApplicationQueriesSchemes).toEqual(["lineauth2"]);
  });

  it("given no URL types at all > then it writes a real URL type, not a bare string", () => {
    expect(plugin.addLineUrlScheme({}).CFBundleURLTypes).toEqual([
      { CFBundleURLSchemes: ["line3rdp.$(PRODUCT_BUNDLE_IDENTIFIER)"] },
    ]);
  });

  it("given the Expo 58 AppDelegate > then the SDK sees opened URLs first, inside the class", () => {
    const patched = plugin.addLineOpenUrlHandler(EXPO_58_APP_DELEGATE, "swift");

    expect(patched).toMatch(/internal import Expo\n\/\/ @generated begin line-login-import[^\n]*\nimport react_native_line\n/);
    expect(patched).toContain("if LineLogin.application(app, open: url, options: options) {");
    expect(patched).toContain("return super.application(app, open: url, options: options)");
    // Inside AppDelegate, ahead of ReactNativeDelegate.
    expect(patched.indexOf("open url: URL,")).toBeLessThan(patched.indexOf("class ReactNativeDelegate"));
    expect(patched.indexOf("open url: URL,")).toBeGreaterThan(patched.indexOf("class AppDelegate"));
    // A second prebuild changes nothing.
    expect(plugin.addLineOpenUrlHandler(patched, "swift")).toBe(patched);
  });

  it("given an Objective-C AppDelegate or another open-URL override > then it stops instead of guessing", () => {
    expect(() => plugin.addLineOpenUrlHandler("#import \"AppDelegate.h\"", "objc")).toThrow(/Swift AppDelegate/);
    const other = EXPO_58_APP_DELEGATE.replace(
      "  var window: UIWindow?",
      "  var window: UIWindow?\n  override func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool { true }",
    );
    expect(() => plugin.addLineOpenUrlHandler(other, "swift")).toThrow(/already overrides/);
  });

  it("given the app config > then the iOS half is wired behind the same LINE switch as Android", () => {
    const config = readFileSync(join(__dirname, "../../app.config.js"), "utf8");
    expect(config).toContain('...(lineNativeConfigured ? ["./plugins/withLineAndroidLogin"] : []),');
    expect(config).toContain('...(lineNativeConfigured ? ["./plugins/withLineIosLogin"] : []),');
    // The vendor's plugin cannot patch this AppDelegate; it must never be listed.
    expect(config).not.toMatch(/["']@xmartlabs\/react-native-line["']\s*[,\]]/);
  });
});

describe("LINE sign-in return URL", () => {
  it("given the SDK's line3rdp return > then the router ignores it", () => {
    const url = "line3rdp.co.gogocash.app://authorize?code=abc&state=xyz";
    expect(isLineSdkCallbackUrl(url)).toBe(true);
    expect(redirectSystemPath({ initial: false, path: url })).toBeNull();
    expect(redirectSystemPath({ initial: true, path: url })).toBeNull();
  });

  it("given Firebase Auth's reCAPTCHA return > then the router ignores it too", () => {
    const url = "app-1-729804769570-ios-7be0bcb02eb4a94fac7d7b://firebaseauth/link?deep_link_id=x";
    expect(isFirebaseAuthCallbackUrl(url)).toBe(true);
    expect(redirectSystemPath({ initial: false, path: url })).toBeNull();
  });

  it("given the app's own links > then they pass through unchanged", () => {
    for (const url of [
      "gogocash://wallet",
      "https://app.gogocash.co/shop/1?ref=AB12",
      "co.gogocash.app://login",
      "gogocash://firebaseauth-help",
    ]) {
      expect(isLineSdkCallbackUrl(url)).toBe(false);
      expect(isFirebaseAuthCallbackUrl(url)).toBe(false);
      expect(redirectSystemPath({ initial: false, path: url })).toBe(url);
    }
  });
});
