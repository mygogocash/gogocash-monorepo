// iOS Facebook Login, Limited Login only (owner, 2026-10-19). Applied only when
// native Facebook is configured (EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS contains
// `facebook`, plus the Meta app id and client token), like the Android half.
//
// Reuses react-native-fbsdk-next's own Info.plist helpers (the Android plugin
// does the same for its manifest): FacebookAppID, FacebookClientToken,
// FacebookDisplayName, the fb<app id> URL scheme and Meta's query schemes.
// Automatic app events and advertiser-ID collection stay off, and the SDK is
// started only after consent (withFacebookIosDeferredInit).

const { createRunOncePlugin, withInfoPlist } = require("@expo/config-plugins");
const { setFacebookConfig } = require("react-native-fbsdk-next/plugin/build/withFacebookIOS");

function facebookIosInfoPlist(props, infoPlist) {
  if (!props.appID || !props.clientToken || !props.displayName || !props.scheme) {
    throw new Error("Facebook iOS Login requires appID, clientToken, displayName, and scheme");
  }
  // Forced off whatever the caller passes: these are privacy commitments, not options.
  return setFacebookConfig(
    {
      ...props,
      advertiserIDCollectionEnabled: false,
      autoLogAppEventsEnabled: false,
      isAutoInitEnabled: false,
    },
    infoPlist,
  );
}

function withFacebookIosLogin(config, props = {}) {
  facebookIosInfoPlist(props, {});
  return withInfoPlist(config, (modConfig) => {
    modConfig.modResults = facebookIosInfoPlist(props, modConfig.modResults);
    return modConfig;
  });
}

module.exports = createRunOncePlugin(withFacebookIosLogin, "withFacebookIosLogin", "1.0.0");
module.exports.facebookIosInfoPlist = facebookIosInfoPlist;
