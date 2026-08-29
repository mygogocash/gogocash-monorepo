// Play Console release 81 (0.9.0) recommended actions:
// 1. Edge-to-edge on Android < 15 (RN 0.86 only turns the flag on when
//    gradle.properties has edgeToEdgeEnabled=true).
// 2. Call androidx.activity.EdgeToEdge.enable instead of the deprecated
//    Window.setStatusBarColor / setNavigationBarColor path.
// 3. Drop portrait / non-resizable activity locks so tablets, foldables, and
//    ChromeOS can rotate and resize.
//
// Expo's orientation plugin still writes android:screenOrientation from
// app.config `orientation` (kept "portrait" for iPhone). This plugin reapplies
// the Android unlock on the manifest mod and again in `finalized` so it wins.

const fs = require("node:fs");
const path = require("node:path");

const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withAndroidStyles,
  withAppBuildGradle,
  withFinalizedMod,
  withGradleProperties,
  withMainActivity,
} = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

const EDGE_TO_EDGE_GRADLE_KEYS = [
  "edgeToEdgeEnabled",
  "react.edgeToEdgeEnabled",
];
const OPT_OUT_ATTR = "android:windowOptOutEdgeToEdgeEnforcement";
const MAIN_ACTIVITY_TAG = "gogocash-play-edge-to-edge";
const APP_GRADLE_TAG = "gogocash-play-edge-to-edge-dep";
// androidx.activity.EdgeToEdge is missing from :app on EAS even with an
// explicit activity:1.9.3 implementation (builds 6b769e74, 5612990d,
// 75f2daca, 0c0e7d44). WindowCompat is already on the app classpath.
const EDGE_TO_EDGE_ENABLE_KT =
  "androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)";
const EDGE_TO_EDGE_ENABLE_JAVA =
  "androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), false)";
const ACTIVITY_ARTIFACT = "androidx.activity:activity:1.9.3";

function eachActivity(androidManifest, visit) {
  const applications = androidManifest?.manifest?.application ?? [];
  for (const application of applications) {
    for (const activity of application.activity ?? []) {
      visit(activity);
    }
  }
}

function applyPlayAndroidManifest(androidManifest) {
  const applications = androidManifest?.manifest?.application ?? [];
  for (const application of applications) {
    application.$ = application.$ ?? {};
    application.$["android:resizeableActivity"] = "true";
    delete application.$["android:maxAspectRatio"];
    delete application.$["android:minAspectRatio"];
  }

  eachActivity(androidManifest, (activity) => {
    activity.$ = activity.$ ?? {};
    activity.$["android:screenOrientation"] = "unspecified";
    activity.$["android:resizeableActivity"] = "true";
    activity.$["android:windowSoftInputMode"] = "adjustResize";
    delete activity.$["android:maxAspectRatio"];
    delete activity.$["android:minAspectRatio"];
  });

  return androidManifest;
}

function upsertGradleProperty(props, key, value) {
  const existing = props.find(
    (entry) => entry.type === "property" && entry.key === key,
  );
  if (existing) {
    existing.value = value;
    return;
  }
  props.push({ type: "property", key, value });
}

function applyPlayGradleProperties(props) {
  const next = [...props];
  for (const key of EDGE_TO_EDGE_GRADLE_KEYS) {
    upsertGradleProperty(next, key, "true");
  }
  return next;
}

function applyPlayAppBuildGradle(contents) {
  if (
    contents.includes(`implementation("${ACTIVITY_ARTIFACT}")`) ||
    contents.includes(`@generated begin ${APP_GRADLE_TAG}`)
  ) {
    return contents;
  }
  const merged = mergeContents({
    src: contents,
    tag: APP_GRADLE_TAG,
    anchor: /dependencies\s*\{/,
    offset: 1,
    comment: "//",
    newSrc: `    implementation("${ACTIVITY_ARTIFACT}")`,
  });
  if (!merged.didMerge) {
    throw new Error(
      "app/build.gradle is missing dependencies { }; cannot add EdgeToEdge",
    );
  }
  return merged.contents;
}

function applyPlayMainActivity(contents, language) {
  if (contents.includes("WindowCompat.setDecorFitsSystemWindows")) {
    return contents;
  }
  const statement =
    language === "java" ? `${EDGE_TO_EDGE_ENABLE_JAVA};` : EDGE_TO_EDGE_ENABLE_KT;
  let next = contents.replace(
    /androidx\.activity\.EdgeToEdge\.enable\s*\(\s*this\s*\)\s*;?/,
    statement,
  );
  if (next.includes("WindowCompat.setDecorFitsSystemWindows")) {
    return next;
  }
  const merged = mergeContents({
    src: next,
    tag: MAIN_ACTIVITY_TAG,
    anchor: /super\.onCreate\s*\(/,
    offset: 1,
    comment: "//",
    newSrc: statement,
  });
  if (!merged.didMerge) {
    throw new Error(
      "MainActivity is missing super.onCreate; cannot enable edge-to-edge",
    );
  }
  return merged.contents;
}

function applyPlayStyles(styles) {
  const groups = styles?.resources?.style ?? [];
  for (const style of groups) {
    if (style.$?.name !== "AppTheme") continue;
    style.item = style.item ?? [];
    const existing = style.item.find((item) => item.$?.name === OPT_OUT_ATTR);
    if (existing) {
      existing._ = "false";
    } else {
      style.item.push({ $: { name: OPT_OUT_ATTR }, _: "false" });
    }
  }
  return styles;
}

function withPlayAndroidWindow(config) {
  config = withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = applyPlayAndroidManifest(modConfig.modResults);
    return modConfig;
  });

  config = withGradleProperties(config, (modConfig) => {
    modConfig.modResults = applyPlayGradleProperties(modConfig.modResults);
    return modConfig;
  });

  config = withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== "groovy") {
      throw new Error(
        `app/build.gradle language is ${modConfig.modResults.language}; EdgeToEdge dep expects Groovy`,
      );
    }
    modConfig.modResults.contents = applyPlayAppBuildGradle(
      modConfig.modResults.contents,
    );
    return modConfig;
  });

  config = withMainActivity(config, (modConfig) => {
    const language = modConfig.modResults.language === "java" ? "java" : "kt";
    modConfig.modResults.contents = applyPlayMainActivity(
      modConfig.modResults.contents,
      language,
    );
    return modConfig;
  });

  config = withAndroidStyles(config, (modConfig) => {
    modConfig.modResults = applyPlayStyles(modConfig.modResults);
    return modConfig;
  });

  config = withFinalizedMod(config, [
    "android",
    async (modConfig) => {
      const root = modConfig.modRequest.platformProjectRoot;
      const manifestPath = path.join(root, "app/src/main/AndroidManifest.xml");
      if (fs.existsSync(manifestPath)) {
        const manifest =
          await AndroidConfig.Manifest.readAndroidManifestAsync(manifestPath);
        applyPlayAndroidManifest(manifest);
        await AndroidConfig.Manifest.writeAndroidManifestAsync(
          manifestPath,
          manifest,
        );
      }
      const gradlePath = path.join(root, "app/build.gradle");
      if (fs.existsSync(gradlePath)) {
        const current = fs.readFileSync(gradlePath, "utf8");
        const next = applyPlayAppBuildGradle(current);
        if (next !== current) {
          fs.writeFileSync(gradlePath, next);
        }
      }
      return modConfig;
    },
  ]);

  return config;
}

module.exports = createRunOncePlugin(
  withPlayAndroidWindow,
  "withPlayAndroidWindow",
  "1.0.0",
);
module.exports.applyPlayAndroidManifest = applyPlayAndroidManifest;
module.exports.applyPlayGradleProperties = applyPlayGradleProperties;
module.exports.applyPlayMainActivity = applyPlayMainActivity;
module.exports.applyPlayAppBuildGradle = applyPlayAppBuildGradle;
module.exports.applyPlayStyles = applyPlayStyles;
module.exports.EDGE_TO_EDGE_GRADLE_KEYS = EDGE_TO_EDGE_GRADLE_KEYS;
module.exports.ACTIVITY_ARTIFACT = ACTIVITY_ARTIFACT;
