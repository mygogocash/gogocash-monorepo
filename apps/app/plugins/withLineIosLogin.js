// iOS LINE Login (owner, 2026-10-19). Replaces @xmartlabs/react-native-line's own
// Expo plugin, which this app never applies: its Swift branch anchors on an
// `application(_:open:options:)` override that the Expo 58 AppDelegate no longer
// has (URLs arrive through the scene delegate and are forwarded), and its
// Info.plist branch writes a bare string into CFBundleURLTypes when the key is
// missing and re-adds the scheme on every prebuild.
//
// It adds:
// - the `line3rdp.<bundle id>` URL scheme LINE returns to,
// - `lineauth2` to LSApplicationQueriesSchemes, so the SDK can open the LINE app,
// - an AppDelegate `application(_:open:options:)` override that gives the URL to
//   the SDK first. ExpoAppSceneDelegate forwards every scene URL to it.
//
// Applied only when native LINE is configured (EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS
// contains `line` and EXPO_PUBLIC_LINE_CHANNEL_ID is set), like the Android half.

const {
  createRunOncePlugin,
  withAppDelegate,
  withInfoPlist,
} = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

const LINE_URL_SCHEME = "line3rdp.$(PRODUCT_BUNDLE_IDENTIFIER)";
const LINE_QUERIES_SCHEME = "lineauth2";
const LINE_SWIFT_MODULE = "react_native_line";

function addLineUrlScheme(infoPlist) {
  const urlTypes = Array.isArray(infoPlist.CFBundleURLTypes)
    ? infoPlist.CFBundleURLTypes
    : [];
  const already = urlTypes.some(
    (type) =>
      Array.isArray(type?.CFBundleURLSchemes) &&
      type.CFBundleURLSchemes.includes(LINE_URL_SCHEME),
  );
  if (!already) {
    urlTypes.push({ CFBundleURLSchemes: [LINE_URL_SCHEME] });
  }
  infoPlist.CFBundleURLTypes = urlTypes;

  const queries = Array.isArray(infoPlist.LSApplicationQueriesSchemes)
    ? infoPlist.LSApplicationQueriesSchemes
    : [];
  if (!queries.includes(LINE_QUERIES_SCHEME)) {
    queries.push(LINE_QUERIES_SCHEME);
  }
  infoPlist.LSApplicationQueriesSchemes = queries;
  return infoPlist;
}

const OPEN_URL_OVERRIDE = `
  // LINE Login returns to line3rdp.<bundle id>; the SDK must see the URL first.
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    if LineLogin.application(app, open: url, options: options) {
      return true
    }
    return super.application(app, open: url, options: options)
  }`;

function addLineOpenUrlHandler(appDelegate, language) {
  if (language !== "swift") {
    throw new Error(
      `withLineIosLogin: expected a Swift AppDelegate, got ${language ?? "unknown"}.`,
    );
  }
  if (/open url: URL,/.test(appDelegate) && !appDelegate.includes("LineLogin.application(")) {
    // Another plugin already overrides the method; a second one would not compile.
    throw new Error(
      "withLineIosLogin: the AppDelegate already overrides application(_:open:options:); route LINE through it.",
    );
  }
  const withImport = mergeContents({
    anchor: /^(internal )?import Expo$/,
    comment: "//",
    newSrc: `import ${LINE_SWIFT_MODULE}`,
    offset: 1,
    src: appDelegate,
    tag: "line-login-import",
  });
  const withHandler = mergeContents({
    anchor: /^\s*var reactNativeFactory: RCTReactNativeFactory\?$/,
    comment: "//",
    newSrc: OPEN_URL_OVERRIDE,
    offset: 1,
    src: withImport.contents,
    tag: "line-login-open-url",
  });
  return withHandler.contents;
}

function withLineIosLogin(config) {
  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults = addLineUrlScheme(modConfig.modResults);
    return modConfig;
  });
  return withAppDelegate(config, (modConfig) => {
    modConfig.modResults.contents = addLineOpenUrlHandler(
      modConfig.modResults.contents,
      modConfig.modResults.language,
    );
    return modConfig;
  });
}

module.exports = createRunOncePlugin(withLineIosLogin, "withLineIosLogin", "1.0.0");
module.exports.LINE_QUERIES_SCHEME = LINE_QUERIES_SCHEME;
module.exports.LINE_URL_SCHEME = LINE_URL_SCHEME;
module.exports.addLineOpenUrlHandler = addLineOpenUrlHandler;
module.exports.addLineUrlScheme = addLineUrlScheme;
