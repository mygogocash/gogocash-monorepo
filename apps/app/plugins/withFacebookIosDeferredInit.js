// Meta's iOS SDK must not start at launch (owner, 2026-10-19; the iOS half of the
// Android posture in withFacebookStorePrivacy + the facebook-deferred-initializer
// module).
//
// react-native-fbsdk-next 13.4.3 ships an Expo AppDelegate subscriber
// (ios/ExpoAdapterFBSDKNext/FacebookAppDelegate.swift) whose didFinishLaunching
// calls ApplicationDelegate.shared.application(_:didFinishLaunchingWithOptions:).
// Since FBSDK v9 that call initializes the SDK (the FacebookAutoInitEnabled
// opt-out was removed), so every launch would start Meta's SDK and its network
// configuration fetch before the member has passed the legal-consent boxes.
//
// This rewrites the subscriber at prebuild: no launch hook, and the open-URL
// hand-off only for Meta's own fb<app id>:// returns. GoGoCash starts the SDK
// itself after consent (src/auth/nativeFacebookSdkInitializer.ts).
//
// iOS autolinks the package whether or not Facebook is configured, so this runs
// on every iOS prebuild. Prebuild runs after dependency install on EAS and local
// builds, so the rewrite lands before CocoaPods compiles the adapter. Same
// pattern as withLineLoginActivityAccessor.

const fs = require("node:fs/promises");
const path = require("node:path");

const { createRunOncePlugin, withDangerousMod } = require("@expo/config-plugins");

const MARKER = "GoGoCash: plugins/withFacebookIosDeferredInit.js";

const UPSTREAM_LAUNCH_CALL =
  /ApplicationDelegate\.shared\.application\(\s*application,\s*didFinishLaunchingWithOptions:\s*launchOptions\s*\)/;

const DEFERRED_SUBSCRIBER = `import ExpoModulesCore
import FBSDKCoreKit

// ${MARKER}
// Meta's SDK never starts at launch: GoGoCash starts it after the legal-consent
// gate (src/auth/nativeFacebookSdkInitializer.ts), as on Android. Do not edit
// here; the file is rewritten on every iOS prebuild.
public class FacebookAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey : Any] = [:]) -> Bool {
    // Only Meta's own fb<app id>:// returns, so other links never touch the SDK.
    guard let scheme = url.scheme, scheme.range(of: "^fb[0-9]+$", options: .regularExpression) != nil else {
      return false
    }
    return ApplicationDelegate.shared.application(
      application,
      open: url,
      sourceApplication: options[UIApplication.OpenURLOptionsKey.sourceApplication] as? String,
      annotation: options[UIApplication.OpenURLOptionsKey.annotation]
    )
  }
}
`;

function deferFacebookAppDelegate(contents) {
  if (contents.includes(MARKER)) {
    return DEFERRED_SUBSCRIBER;
  }
  if (UPSTREAM_LAUNCH_CALL.test(contents) && /class FacebookAppDelegate: ExpoAppDelegateSubscriber/.test(contents)) {
    return DEFERRED_SUBSCRIBER;
  }
  // Loud, not lenient: an upstream rewrite we do not recognise must be looked at,
  // not silently shipped with a launch-time SDK start.
  throw new Error(
    "react-native-fbsdk-next's FacebookAppDelegate.swift changed shape — review it and update withFacebookIosDeferredInit.",
  );
}

function facebookAppDelegatePath(projectRoot) {
  const manifest = require.resolve("react-native-fbsdk-next/package.json", {
    paths: [projectRoot],
  });
  return path.join(path.dirname(manifest), "ios/ExpoAdapterFBSDKNext/FacebookAppDelegate.swift");
}

function withFacebookIosDeferredInit(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const file = facebookAppDelegatePath(modConfig.modRequest.projectRoot);
      const contents = await fs.readFile(file, "utf8");
      const deferred = deferFacebookAppDelegate(contents);
      if (deferred !== contents) {
        await fs.writeFile(file, deferred, "utf8");
      }
      return modConfig;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withFacebookIosDeferredInit,
  "withFacebookIosDeferredInit",
  "1.0.0",
);
module.exports.deferFacebookAppDelegate = deferFacebookAppDelegate;
module.exports.facebookAppDelegatePath = facebookAppDelegatePath;
