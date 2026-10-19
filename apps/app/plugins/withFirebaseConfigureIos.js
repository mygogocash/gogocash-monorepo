// FirebaseApp.configure() for the Expo 58 AppDelegate (found 2026-10-19).
//
// @react-native-firebase/app's plugin inserts the call above
// `factory.startReactNative(` (or the older `self.moduleName = …`). Expo 58 moved
// React Native's start into SceneDelegate, so neither anchor exists: the plugin
// logs "Unable to determine correct Firebase insertion point" and skips it. The
// app then has no default Firebase app — phone OTP and native Google sign-in
// fail, and the Google button hides itself (#1782 probe). Every iOS store build
// up to 1.0.7 was on SDK 57, where the anchor still existed.
//
// Applied only when GoogleService-Info.plist is part of the build:
// FirebaseApp.configure() throws at launch without it.

const { createRunOncePlugin, withAppDelegate } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

const CONFIGURE = "FirebaseApp.configure()";

function addFirebaseConfigure(appDelegate, language) {
  if (language !== "swift") {
    throw new Error(
      `withFirebaseConfigureIos: expected a Swift AppDelegate, got ${language ?? "unknown"}.`,
    );
  }
  // React Native Firebase managed to insert it (an older template): nothing to do.
  if (appDelegate.includes(CONFIGURE)) return appDelegate;

  let contents = appDelegate;
  if (!/^\s*import FirebaseCore\s*$/m.test(contents)) {
    contents = mergeContents({
      anchor: /^(internal )?import Expo$/,
      comment: "//",
      newSrc: "import FirebaseCore",
      offset: 1,
      src: contents,
      tag: "firebase-configure-import",
    }).contents;
  }
  return mergeContents({
    // Before the app delegate returns, and so before SceneDelegate starts React Native.
    anchor: /^\s*return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)$/,
    comment: "//",
    newSrc: `    ${CONFIGURE}`,
    offset: 0,
    src: contents,
    tag: "firebase-configure",
  }).contents;
}

function withFirebaseConfigureIos(config) {
  return withAppDelegate(config, (modConfig) => {
    modConfig.modResults.contents = addFirebaseConfigure(
      modConfig.modResults.contents,
      modConfig.modResults.language,
    );
    return modConfig;
  });
}

module.exports = createRunOncePlugin(
  withFirebaseConfigureIos,
  "withFirebaseConfigureIos",
  "1.0.0",
);
module.exports.addFirebaseConfigure = addFirebaseConfigure;
