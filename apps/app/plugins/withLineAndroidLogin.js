// Android-only LINE Login package visibility. The upstream Expo plugin mutates
// iOS AppDelegate + Info.plist only; we never apply it because iOS autolinking
// excludes @xmartlabs/react-native-line until Sign in with Apple is on.

const {
  createRunOncePlugin,
  withAndroidManifest,
} = require("@expo/config-plugins");

const LINE_ANDROID_PACKAGE = "jp.naver.line.android";

function addLinePackageQuery(androidManifest) {
  const manifest = androidManifest.manifest;
  if (!manifest) {
    throw new Error("AndroidManifest.xml is missing the manifest element");
  }

  manifest.queries = Array.isArray(manifest.queries)
    ? manifest.queries
    : manifest.queries
      ? [manifest.queries]
      : [{}];
  const queries = manifest.queries[0] ?? {};
  manifest.queries[0] = queries;
  queries.package = queries.package ?? [];
  const already = queries.package.some(
    (entry) => entry?.$?.["android:name"] === LINE_ANDROID_PACKAGE,
  );
  if (!already) {
    queries.package.push({
      $: { "android:name": LINE_ANDROID_PACKAGE },
    });
  }
  return androidManifest;
}

function withLineAndroidLogin(config) {
  return withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = addLinePackageQuery(modConfig.modResults);
    return modConfig;
  });
}

module.exports = createRunOncePlugin(
  withLineAndroidLogin,
  "withLineAndroidLogin",
  "1.0.0",
);
module.exports.LINE_ANDROID_PACKAGE = LINE_ANDROID_PACKAGE;
module.exports.addLinePackageQuery = addLinePackageQuery;
