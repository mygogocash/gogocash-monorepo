// Facebook Login needs the provider SDK but does not need Android advertising
// identifiers or Privacy Sandbox audiences. The upstream Android libraries
// declare those permissions in their own manifests, so tools:node="remove"
// entries must live in the app manifest and win at Gradle merge time.

const {
  withAndroidManifest,
  withProjectBuildGradle,
} = require("@expo/config-plugins");
const { pinFacebookAndroidSdkVersion } = require("./withFacebookAndroidLogin");

const TOOLS_NS = "http://schemas.android.com/tools";
// AD_ID is no longer Facebook-owned once AdMob is a dependency (#2309).
// tools:node="remove" is app-wide; stripping it here would silently break
// play-services-ads fill. Facebook collection stays off via metadata below.
const FACEBOOK_AD_ID_PERMISSION = "com.google.android.gms.permission.AD_ID";
const FACEBOOK_AD_PERMISSIONS = [
  "android.permission.ACCESS_ADSERVICES_AD_ID",
  "android.permission.ACCESS_ADSERVICES_ATTRIBUTION",
  "android.permission.ACCESS_ADSERVICES_CUSTOM_AUDIENCE",
  "android.permission.ACCESS_ADSERVICES_TOPICS",
];
const FACEBOOK_DISABLED_METADATA = [
  "com.facebook.sdk.AutoInitEnabled",
  "com.facebook.sdk.AutoLogAppEventsEnabled",
  "com.facebook.sdk.AdvertiserIDCollectionEnabled",
];
const FACEBOOK_INIT_PROVIDER = "com.facebook.internal.FacebookInitProvider";
// facebook-common declares these for the login UI. They only have a job when
// the native Facebook login plugin is configured for the build; otherwise the
// exported CustomTabActivity is an entry point with nothing behind it.
const FACEBOOK_LOGIN_ACTIVITIES = [
  "com.facebook.FacebookActivity",
  "com.facebook.CustomTabMainActivity",
  "com.facebook.CustomTabActivity",
];

function getMainApplication(manifest) {
  const mainApplication = manifest.application?.find((application) =>
    application?.$?.["android:name"]?.endsWith(".MainApplication"),
  );
  if (!mainApplication) {
    throw new Error(
      "AndroidManifest.xml is missing the required MainApplication element",
    );
  }
  return mainApplication;
}

function forceRemovePermission(manifest, name) {
  manifest["uses-permission"] = manifest["uses-permission"] ?? [];
  const entry = manifest["uses-permission"].find(
    (permission) => permission?.$?.["android:name"] === name,
  );
  if (entry) {
    entry.$["tools:node"] = "remove";
  } else {
    manifest["uses-permission"].push({
      $: { "android:name": name, "tools:node": "remove" },
    });
  }
}

function forceDisableMetadata(manifest, name) {
  const mainApplication = getMainApplication(manifest);
  mainApplication["meta-data"] = mainApplication["meta-data"] ?? [];
  const entry = mainApplication["meta-data"].find(
    (metadata) => metadata?.$?.["android:name"] === name,
  );
  if (entry) {
    entry.$["android:value"] = "false";
  } else {
    mainApplication["meta-data"].push({
      $: { "android:name": name, "android:value": "false" },
    });
  }
}

function forceRemoveProcessStartInitializer(manifest) {
  const mainApplication = getMainApplication(manifest);
  mainApplication.provider = mainApplication.provider ?? [];
  const entry = mainApplication.provider.find(
    (provider) => provider?.$?.["android:name"] === FACEBOOK_INIT_PROVIDER,
  );
  const attributes = {
    "android:authorities": "${applicationId}.FacebookInitProvider",
    "android:exported": "false",
    "android:name": FACEBOOK_INIT_PROVIDER,
    "tools:node": "remove",
  };
  if (entry) {
    entry.$ = attributes;
  } else {
    mainApplication.provider.push({ $: attributes });
  }
}

function forceRemoveActivity(manifest, name) {
  const mainApplication = getMainApplication(manifest);
  mainApplication.activity = mainApplication.activity ?? [];
  const attributes = { "android:name": name, "tools:node": "remove" };
  const entry = mainApplication.activity.find(
    (activity) => activity?.$?.["android:name"] === name,
  );
  if (entry) {
    entry.$ = attributes;
  } else {
    mainApplication.activity.push({ $: attributes });
  }
}

/**
 * @param {object} manifest
 * @param {{ facebookLoginConfigured?: boolean }} [options] Login activities are
 *   removed only when the caller says native Facebook login is not configured.
 */
function applyFacebookStorePrivacyManifest(manifest, options = {}) {
  manifest.$ = manifest.$ ?? {};
  manifest.$["xmlns:tools"] = manifest.$["xmlns:tools"] ?? TOOLS_NS;
  for (const permission of FACEBOOK_AD_PERMISSIONS) {
    forceRemovePermission(manifest, permission);
  }

  for (const name of FACEBOOK_DISABLED_METADATA) {
    forceDisableMetadata(manifest, name);
  }
  forceRemoveProcessStartInitializer(manifest);
  if (options.facebookLoginConfigured === false) {
    for (const name of FACEBOOK_LOGIN_ACTIVITIES) {
      forceRemoveActivity(manifest, name);
    }
  }
  return manifest;
}

function withFacebookStorePrivacy(config, options = {}) {
  config = withAndroidManifest(config, (cfg) => {
    applyFacebookStorePrivacyManifest(cfg.modResults.manifest, options);
    return cfg;
  });
  return withProjectBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== "groovy") {
      throw new Error("Facebook Android SDK pin requires Groovy build.gradle");
    }
    cfg.modResults.contents = pinFacebookAndroidSdkVersion(
      cfg.modResults.contents,
    );
    return cfg;
  });
}

module.exports = withFacebookStorePrivacy;
module.exports.applyFacebookStorePrivacyManifest =
  applyFacebookStorePrivacyManifest;
module.exports.FACEBOOK_AD_ID_PERMISSION = FACEBOOK_AD_ID_PERMISSION;
module.exports.FACEBOOK_AD_PERMISSIONS = FACEBOOK_AD_PERMISSIONS;
module.exports.FACEBOOK_DISABLED_METADATA = FACEBOOK_DISABLED_METADATA;
module.exports.FACEBOOK_INIT_PROVIDER = FACEBOOK_INIT_PROVIDER;
module.exports.FACEBOOK_LOGIN_ACTIVITIES = FACEBOOK_LOGIN_ACTIVITIES;
module.exports.pinFacebookAndroidSdkVersion = pinFacebookAndroidSdkVersion;
