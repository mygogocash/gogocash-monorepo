// Android-only AdMob APPLICATION_ID. Do not register the vendor Expo plugin:
// Path B (#2307) forbids iOS ATT and Apple conversion-attribution keys.
// iOS autolinking excludes the Google Mobile Ads native module.

const { createRunOncePlugin, withAndroidManifest } = require("@expo/config-plugins");

const TOOLS_NS = "http://schemas.android.com/tools";
const APPLICATION_ID_META = "com.google.android.gms.ads.APPLICATION_ID";
const DELAY_MEASUREMENT_META =
  "com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT";
const AD_ID_PERMISSION = "com.google.android.gms.permission.AD_ID";
const GOOGLE_SAMPLE_ANDROID_APP_ID = "ca-app-pub-3940256099942544~3347511713";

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

function applyRewardedAdsAndroidManifest(
  manifest,
  { androidAppId = "", requireAppId = false } = {},
) {
  const configured =
    typeof androidAppId === "string" ? androidAppId.trim() : "";
  if (!configured && requireAppId) {
    throw new Error(
      "EXPO_PUBLIC_ADMOB_ANDROID_APP_ID is required for production Android ads builds",
    );
  }
  const value = configured || GOOGLE_SAMPLE_ANDROID_APP_ID;
  manifest.$ = manifest.$ ?? {};
  manifest.$["xmlns:tools"] = manifest.$["xmlns:tools"] ?? TOOLS_NS;
  upsertMetaData(getMainApplication(manifest), {
    "android:name": APPLICATION_ID_META,
    "android:value": value,
    "tools:replace": "android:value",
  });
  upsertMetaData(getMainApplication(manifest), {
    "android:name": DELAY_MEASUREMENT_META,
    "android:value": "true",
    "tools:replace": "android:value",
  });
  declareAdIdPermission(manifest);
  return manifest;
}

function upsertMetaData(mainApplication, attributes) {
  mainApplication["meta-data"] = mainApplication["meta-data"] ?? [];
  const entry = mainApplication["meta-data"].find(
    (metadata) => metadata?.$?.["android:name"] === attributes["android:name"],
  );
  if (entry) {
    entry.$ = attributes;
  } else {
    mainApplication["meta-data"].push({ $: attributes });
  }
}

function declareAdIdPermission(manifest) {
  manifest["uses-permission"] = manifest["uses-permission"] ?? [];
  const entry = manifest["uses-permission"].find(
    (permission) => permission?.$?.["android:name"] === AD_ID_PERMISSION,
  );
  if (entry) {
    delete entry.$["tools:node"];
    return;
  }
  manifest["uses-permission"].push({
    $: { "android:name": AD_ID_PERMISSION },
  });
}

function withRewardedAdsAndroid(config, props = {}) {
  return withAndroidManifest(config, (cfg) => {
    applyRewardedAdsAndroidManifest(cfg.modResults.manifest, props);
    return cfg;
  });
}

module.exports = createRunOncePlugin(
  withRewardedAdsAndroid,
  "withRewardedAdsAndroid",
  "1.0.0",
);
module.exports.applyRewardedAdsAndroidManifest =
  applyRewardedAdsAndroidManifest;
