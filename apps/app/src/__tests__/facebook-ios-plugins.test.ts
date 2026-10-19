import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isFacebookSdkCallbackUrl } from "@mobile/auth/nativeAuthCallbackUrl";

import { redirectSystemPath } from "../../app/+native-intent";

// Plain CJS config plugins — imported directly so the rewrites are testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const deferredInit = require("../../plugins/withFacebookIosDeferredInit.js");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const iosLogin = require("../../plugins/withFacebookIosLogin.js");

// react-native-fbsdk-next 13.4.3's subscriber, inline: the installed copy may
// already have been rewritten by a local prebuild.
const UPSTREAM_SUBSCRIBER = `import ExpoModulesCore
import FBSDKCoreKit

public class FacebookAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey : Any]? = nil) -> Bool {
    ApplicationDelegate.shared.application(
      application,
      didFinishLaunchingWithOptions: launchOptions
    )
    return true
  }

  public func application(_ application: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey : Any] = [:]) -> Bool {
    return ApplicationDelegate.shared.application(
      application,
      open: url,
      sourceApplication: options[UIApplication.OpenURLOptionsKey.sourceApplication] as? String,
      annotation: options[UIApplication.OpenURLOptionsKey.annotation]
    )
  }
}
`;

const PROPS = {
  appID: "123456789",
  clientToken: "public-client-token",
  displayName: "GoGoCash",
  scheme: "fb123456789",
};

describe("Meta's iOS SDK never starts at launch", () => {
  it("given the upstream subscriber > then its launch-time SDK start is gone and only fb<app id> URLs reach Meta", () => {
    const deferred = deferredInit.deferFacebookAppDelegate(UPSTREAM_SUBSCRIBER);

    expect(deferred).not.toMatch(/didFinishLaunchingWithOptions/);
    expect(deferred).toContain("public class FacebookAppDelegate: ExpoAppDelegateSubscriber");
    expect(deferred).toContain('scheme.range(of: "^fb[0-9]+$", options: .regularExpression) != nil else {\n      return false');
    // A second prebuild changes nothing.
    expect(deferredInit.deferFacebookAppDelegate(deferred)).toBe(deferred);
  });

  it("given the installed package > then its subscriber is still a shape the rewrite recognises", () => {
    const installed = readFileSync(deferredInit.facebookAppDelegatePath(join(__dirname, "../..")), "utf8");
    expect(() => deferredInit.deferFacebookAppDelegate(installed)).not.toThrow();
  });

  it("given an upstream file it does not recognise > then prebuild stops instead of shipping a launch-time start", () => {
    expect(() => deferredInit.deferFacebookAppDelegate("public class Something {}\n")).toThrow(/changed shape/);
  });
});

describe("iOS Facebook Login Info.plist", () => {
  it("given the Meta values > then the SDK keys are written with events, ad id and auto-init forced off", () => {
    const plist = iosLogin.facebookIosInfoPlist(
      { ...PROPS, autoLogAppEventsEnabled: true },
      {
        CFBundleURLTypes: [{ CFBundleURLSchemes: ["gogocash"] }],
        LSApplicationQueriesSchemes: ["lineauth2"],
      },
    );

    expect(plist).toMatchObject({
      FacebookAdvertiserIDCollectionEnabled: false,
      FacebookAppID: "123456789",
      FacebookAutoInitEnabled: false,
      FacebookAutoLogAppEventsEnabled: false,
      FacebookClientToken: "public-client-token",
      FacebookDisplayName: "GoGoCash",
    });
    expect(plist.CFBundleURLTypes.flatMap((type: { CFBundleURLSchemes: string[] }) => type.CFBundleURLSchemes)).toEqual(
      expect.arrayContaining(["gogocash", "fb123456789"]),
    );
    expect(plist.LSApplicationQueriesSchemes).toEqual(expect.arrayContaining(["lineauth2", "fbapi", "fbauth2"]));
  });

  it("given a missing Meta value > then prebuild stops", () => {
    expect(() => iosLogin.facebookIosInfoPlist({ ...PROPS, clientToken: "" }, {})).toThrow(/requires appID, clientToken/);
  });

  it("given the app config > then the deferral is unconditional and the login plist rides the Facebook switch", () => {
    const config = readFileSync(join(__dirname, "../../app.config.js"), "utf8");
    expect(config).toContain('"./plugins/withFacebookIosDeferredInit",');
    expect(config).toContain("...(facebookNativeConfigured ? [facebookSignInPlugin, facebookIosSignInPlugin] : []),");
  });
});

describe("Facebook sign-in return URL", () => {
  it("given Meta's fb<app id> return > then the router ignores it, and look-alikes pass", () => {
    expect(isFacebookSdkCallbackUrl("fb123456789://authorize/#state=x")).toBe(true);
    expect(redirectSystemPath({ initial: false, path: "fb123456789://authorize/#state=x" })).toBeNull();
    expect(isFacebookSdkCallbackUrl("fbapp://x")).toBe(false);
    expect(redirectSystemPath({ initial: false, path: "gogocash://facebook" })).toBe("gogocash://facebook");
  });
});
