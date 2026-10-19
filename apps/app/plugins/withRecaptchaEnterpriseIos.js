// Phone sign-in on iOS needs Google's reCAPTCHA Enterprise SDK (found 2026-10-19).
//
// The Firebase project protects phone auth with reCAPTCHA Enterprise (staging:
// PHONE_PROVIDER in AUDIT, toll-fraud protection on, an iOS site key). Firebase
// iOS SDK 12 then runs the reCAPTCHA Enterprise check before sending the SMS and,
// when the SDK is not in the app, fails with
//   [auth/unknown] The reCAPTCHA SDK is not linked to your app.
// which the sign-in screen shows as "Could not complete your request". Only
// Firebase's RecaptchaInterop shim is linked by default; the SDK itself is a
// separate pod (Firebase requires >= 18.7). React Native Firebase has no switch
// for it, so this adds the pod to the app target on every prebuild.
//
// Applied with the other native Firebase plugins (when GoogleService-Info.plist
// is in the build). Android's firebase-auth pulls the reCAPTCHA library itself.

const fs = require("node:fs/promises");
const path = require("node:path");

const { createRunOncePlugin, withDangerousMod } = require("@expo/config-plugins");

const POD_LINE = "  pod 'RecaptchaEnterprise', '~> 18.9'";
const EXISTING_POD = /^\s*pod\s+['"]RecaptchaEnterprise['"].*$/m;
const APP_TARGET_EXPO_MODULES = /^(target\s+['"]GoGoCash['"]\s+do\s*\n\s*use_expo_modules!.*)$/m;

function addRecaptchaEnterprisePod(podfile) {
  const existing = podfile.match(EXISTING_POD);
  if (existing) {
    return existing[0] === POD_LINE ? podfile : podfile.replace(EXISTING_POD, POD_LINE);
  }
  if (!APP_TARGET_EXPO_MODULES.test(podfile)) {
    // Loud, not lenient: a silent no-op ships a build whose phone sign-in fails.
    throw new Error(
      "withRecaptchaEnterpriseIos: could not find `target 'GoGoCash' do` + `use_expo_modules!` in the Podfile.",
    );
  }
  return podfile.replace(
    APP_TARGET_EXPO_MODULES,
    `$1\n  # Firebase phone auth with reCAPTCHA Enterprise (plugins/withRecaptchaEnterpriseIos.js).\n${POD_LINE}`,
  );
}

function withRecaptchaEnterpriseIos(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const podfile = path.join(modConfig.modRequest.platformProjectRoot, "Podfile");
      const contents = await fs.readFile(podfile, "utf8");
      const updated = addRecaptchaEnterprisePod(contents);
      if (updated !== contents) {
        await fs.writeFile(podfile, updated, "utf8");
      }
      return modConfig;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withRecaptchaEnterpriseIos,
  "withRecaptchaEnterpriseIos",
  "1.0.0",
);
module.exports.addRecaptchaEnterprisePod = addRecaptchaEnterprisePod;
