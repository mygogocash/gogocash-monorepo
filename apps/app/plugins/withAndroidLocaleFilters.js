// Config plugin: keep Android resources only for the languages GoGoCash ships
// (en, th, vi). Applied only to the Solana dApp Store lanes (#2995), so no Play
// or internal build changes.
//
// AGP 8.8+ exposes `android.androidResources.localeFilters` (a read-only
// MutableSet<String> on ApplicationAndroidResources) and deprecates
// `defaultConfig.resourceConfigurations`. Because the property has no setter,
// Groovy must mutate the set (`addAll`) instead of reassigning it (`+=`).
// Gradle-side proof is the dappstore-devnet APK: `aapt2 dump badging` lists
// only en/th/vi locales.

const {
  createRunOncePlugin,
  withAppBuildGradle,
} = require("@expo/config-plugins");
const {
  mergeContents,
} = require("@expo/config-plugins/build/utils/generateCode");

const LOCALE_FILTERS = ["en", "th", "vi"];
const APP_GRADLE_TAG = "gogocash-dappstore-locale-filters";
const ANDROID_RESOURCES_ANCHOR = /androidResources\s*\{/;

function localeFiltersLine() {
  const list = LOCALE_FILTERS.map((locale) => `"${locale}"`).join(", ");
  return `        localeFilters.addAll([${list}])`;
}

function applyAndroidLocaleFilters(contents) {
  if (contents.includes(`@generated begin ${APP_GRADLE_TAG}`)) {
    return contents;
  }
  // Checked here rather than left to mergeContents, so the failure names the
  // dApp Store lane instead of a generic anchor mismatch.
  if (!ANDROID_RESOURCES_ANCHOR.test(contents)) {
    throw new Error(
      "app/build.gradle is missing androidResources { }; cannot add the dApp Store locale filter",
    );
  }
  return mergeContents({
    src: contents,
    tag: APP_GRADLE_TAG,
    anchor: ANDROID_RESOURCES_ANCHOR,
    offset: 1,
    comment: "//",
    newSrc: localeFiltersLine(),
  }).contents;
}

function applyAndroidLocaleFiltersMod(modConfig) {
  if (modConfig.modResults.language !== "groovy") {
    throw new Error(
      `app/build.gradle language is ${modConfig.modResults.language}; the locale filter expects Groovy`,
    );
  }
  modConfig.modResults.contents = applyAndroidLocaleFilters(
    modConfig.modResults.contents,
  );
  return modConfig;
}

function withAndroidLocaleFilters(config) {
  return withAppBuildGradle(config, applyAndroidLocaleFiltersMod);
}

module.exports = createRunOncePlugin(
  withAndroidLocaleFilters,
  "withAndroidLocaleFilters",
  "1.0.0",
);
module.exports.applyAndroidLocaleFilters = applyAndroidLocaleFilters;
module.exports.applyAndroidLocaleFiltersMod = applyAndroidLocaleFiltersMod;
module.exports.LOCALE_FILTERS = LOCALE_FILTERS;
