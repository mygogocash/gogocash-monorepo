// Android Facebook Login config. The upstream Expo plugin also mutates iOS;
// plugins/withFacebookIosLogin.js is the iOS half (Limited Login), and
// plugins/withFacebookIosDeferredInit.js keeps the SDK from starting at launch.

const {
  createRunOncePlugin,
  withProjectBuildGradle,
} = require("@expo/config-plugins");
const {
  withAndroidPermissions,
  withFacebookAppIdString,
  withFacebookManifest,
} = require("react-native-fbsdk-next/plugin/build/withFacebookAndroid");

const FACEBOOK_ANDROID_SDK_VERSION = "18.2.3";

function pinFacebookAndroidSdkVersion(contents) {
  const declaration = `ext.facebookSdkVersion = "${FACEBOOK_ANDROID_SDK_VERSION}"`;
  const existing = /^\s*ext\.facebookSdkVersion\s*=.*$/m;
  if (existing.test(contents)) {
    return contents.replace(existing, declaration);
  }
  return `${declaration}\n${contents}`;
}

function withPinnedFacebookAndroidSdk(config) {
  return withProjectBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== "groovy") {
      throw new Error("Facebook Android SDK pin requires Groovy build.gradle");
    }
    modConfig.modResults.contents = pinFacebookAndroidSdkVersion(
      modConfig.modResults.contents,
    );
    return modConfig;
  });
}

function withFacebookAndroidLogin(config, props = {}) {
  if (
    !props.appID ||
    !props.clientToken ||
    !props.displayName ||
    !props.scheme
  ) {
    throw new Error(
      "Facebook Android Login requires appID, clientToken, displayName, and scheme",
    );
  }

  config = withFacebookAppIdString(config, props);
  config = withFacebookManifest(config, props);
  config = withAndroidPermissions(config, props);
  return withPinnedFacebookAndroidSdk(config);
}

module.exports = createRunOncePlugin(
  withFacebookAndroidLogin,
  "withFacebookAndroidLogin",
  "1.0.0",
);
module.exports.FACEBOOK_ANDROID_SDK_VERSION = FACEBOOK_ANDROID_SDK_VERSION;
module.exports.pinFacebookAndroidSdkVersion = pinFacebookAndroidSdkVersion;
