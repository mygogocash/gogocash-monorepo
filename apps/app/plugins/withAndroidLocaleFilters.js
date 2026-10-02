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

function localeFiltersLine() {
  const list = LOCALE_FILTERS.map((locale) => `"${locale}"`).join(", ");
  return `        localeFilters.addAll([${list}])`;
}

function applyAndroidLocaleFilters(contents) {
  if (contents.includes(`@generated begin ${APP_GRADLE_TAG}`)) {
    return contents;
  }
  const merged = mergeContents({
    src: contents,
    tag: APP_GRADLE_TAG,
    anchor: /androidResources\s*\{/,
    offset: 1,
    comment: "//",
    newSrc: localeFiltersLine(),
  });
  if (!merged.didMerge) {
    throw new Error(
      "app/build.gradle is missing androidResources { }; cannot add the dApp Store locale filter",
    );
  }
  return merged.contents;
}

function withAndroidLocaleFilters(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== "groovy") {
      throw new Error(
        `app/build.gradle language is ${modConfig.modResults.language}; the locale filter expects Groovy`,
      );
    }
    modConfig.modResults.contents = applyAndroidLocaleFilters(
      modConfig.modResults.contents,
    );
    return modConfig;
  });
}

module.exports = createRunOncePlugin(
  withAndroidLocaleFilters,
  "withAndroidLocaleFilters",
  "1.0.0",
);
module.exports.applyAndroidLocaleFilters = applyAndroidLocaleFilters;
module.exports.LOCALE_FILTERS = LOCALE_FILTERS;
