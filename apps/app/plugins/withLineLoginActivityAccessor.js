// @xmartlabs/react-native-line 6.0.1 (the latest release) reads the bare
// `currentActivity` accessor that React Native 0.88 removed from
// ReactContextBaseJavaModule, so LineLoginModule.kt:94 no longer compiles and
// every Android native build from main fails at :xmartlabs_react-native-line.
// The activity is still reachable through the module's React context.
//
// Android autolinks the package unconditionally (only iOS excludes it in
// package.json expo.autolinking), so this runs on every Android prebuild, not
// only when LINE native login is configured. Prebuild runs after dependency
// install on EAS, Depot and local builds, so the rewrite lands before Gradle
// compiles the module. A local `expo run:android` or Gradle build against an
// existing android/ skips prebuild, so after a fresh install run
// `npx expo prebuild --platform android` first. Remove this plugin once
// upstream ships a fixed release.

const fs = require("node:fs/promises");
const path = require("node:path");

const {
  createRunOncePlugin,
  withDangerousMod,
} = require("@expo/config-plugins");

const BARE_ACCESSOR = /(?<![.\w])currentActivity\b/g;
const CONTEXT_ACCESSOR = "reactApplicationContext.currentActivity";

function fixLineLoginActivityAccessor(contents) {
  if (BARE_ACCESSOR.test(contents)) {
    BARE_ACCESSOR.lastIndex = 0;
    return contents.replace(BARE_ACCESSOR, CONTEXT_ACCESSOR);
  }
  if (contents.includes(CONTEXT_ACCESSOR)) {
    return contents;
  }
  // Loud, not lenient: an upstream rewrite we do not recognise must be looked
  // at, not silently skipped into a Gradle failure minutes later.
  throw new Error(
    "LineLoginModule.kt no longer reads currentActivity — review @xmartlabs/react-native-line and drop or update withLineLoginActivityAccessor.",
  );
}

function lineLoginModulePath(projectRoot) {
  const manifest = require.resolve(
    "@xmartlabs/react-native-line/package.json",
    { paths: [projectRoot] },
  );
  return path.join(
    path.dirname(manifest),
    "android/src/main/java/com/xmartlabs/line/LineLoginModule.kt",
  );
}

function withLineLoginActivityAccessor(config) {
  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const file = lineLoginModulePath(modConfig.modRequest.projectRoot);
      const contents = await fs.readFile(file, "utf8");
      const fixed = fixLineLoginActivityAccessor(contents);
      if (fixed !== contents) {
        await fs.writeFile(file, fixed, "utf8");
      }
      return modConfig;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withLineLoginActivityAccessor,
  "withLineLoginActivityAccessor",
  "1.0.0",
);
module.exports.fixLineLoginActivityAccessor = fixLineLoginActivityAccessor;
