// react-native-firebase v26 resolves firebase-ios-sdk through Swift Package
// Manager by default on React Native >= 0.75. firebase-ios-sdk's Package.swift
// ships dynamic products only, so SPM cannot coexist with the static frameworks
// this app requires (see the expo-build-properties entry in app.config.js:
// firebase pods define no modules and cannot link as static LIBRARIES). With
// both active, `pod install` fails closed:
//
//   [!] [react-native-firebase] SPM + static linkage is not supported
//
// The vendor's documented remedy for a static-framework project is a Podfile
// global (node_modules/@react-native-firebase/app/firebase_spm.rb). Expo's
// managed prebuild regenerates the Podfile, so the global has to be re-emitted
// on every prebuild rather than committed once.
//
// Unconditional on purpose, matching the static-frameworks entry: autolinking
// pulls the firebase-ios-sdk pods from package.json even when the RNFB config
// plugins are omitted, so the linkage conflict does not depend on
// nativeFirebaseEnabled.

const fs = require("node:fs/promises");
const path = require("node:path");

const {
  createRunOncePlugin,
  withDangerousMod,
} = require("@expo/config-plugins");

const SPM_GLOBAL = "$RNFirebaseDisableSPM = true";
const EXISTING_GLOBAL = /^\$RNFirebaseDisableSPM\s*=.*$/m;
// Expo's template opens the app target as `target 'GoGoCash' do`. The global
// must precede every target block; firebase_spm.rb reads it while the podspecs
// are evaluated inside them.
const FIRST_TARGET = /^target\s+['"]/m;

function disableFirebaseSpm(contents) {
  const existing = contents.match(EXISTING_GLOBAL);
  if (existing) {
    // A generator that emitted `false` keeps SPM: rnfirebase_spm_disabled?
    // compares the value rather than testing defined?. Normalize instead of
    // trusting whatever wrote it.
    return existing[0] === SPM_GLOBAL
      ? contents
      : contents.replace(EXISTING_GLOBAL, SPM_GLOBAL);
  }

  const target = contents.match(FIRST_TARGET);
  if (!target) {
    // Loud, not lenient. A no-op here hands pod install back to SPM and the
    // build dies minutes later inside EAS with an opaque Install pods failure.
    throw new Error(
      "Podfile has no target block to precede — refusing to leave react-native-firebase on SPM with static frameworks.",
    );
  }

  return `${contents.slice(0, target.index)}${SPM_GLOBAL}\n\n${contents.slice(target.index)}`;
}

function withRNFirebaseDisableSPM(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const podfile = path.join(
        modConfig.modRequest.platformProjectRoot,
        "Podfile",
      );
      const contents = await fs.readFile(podfile, "utf8");
      await fs.writeFile(podfile, disableFirebaseSpm(contents), "utf8");
      return modConfig;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withRNFirebaseDisableSPM,
  "withRNFirebaseDisableSPM",
  "1.0.0",
);
module.exports.disableFirebaseSpm = disableFirebaseSpm;
module.exports.SPM_GLOBAL = SPM_GLOBAL;
