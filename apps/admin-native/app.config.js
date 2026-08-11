// Plain-JS dynamic Expo config, matching apps/app. NOT app.config.ts:
// TypeScript 7 ships no JS compiler API, and @expo/require-utils prefers
// require("typescript") for .ts configs — under TS7 that resolves a version
// stub and crashes on ts.ModuleKind.
//
// Identity is deliberately distinct from apps/app so the two Expo apps can be
// installed side by side without sharing a keychain namespace or a deep link.
const appIdentity = {
  displayName: "GoGoCash Admin",
  slug: "gogocash-admin-native",
  scheme: "gogocash-admin",
  iosBundleIdentifier: "co.gogocash.admin",
  androidPackage: "co.gogocash.admin",
};

module.exports = ({ config }) => ({
  ...config,
  name: appIdentity.displayName,
  slug: appIdentity.slug,
  // Same org as the customer app (@gogocash/gogocash-mobile), distinct project.
  owner: "gogocash",
  scheme: appIdentity.scheme,
  version: "0.1.0",
  orientation: "portrait",
  // "automatic", not "light": `userInterfaceStyle: "light"` writes
  // UIUserInterfaceStyle=Light to Info.plist, which pins useColorScheme() to
  // "light" forever and also locks the native Stack header, keyboard appearance
  // and scroll indicators. The operator's OS preference cannot be honoured
  // without this. Dark COLOURS remain gated separately by DARK_MODE_ENABLED in
  // src/theme/darkModeFlag.ts until the migration ratchet reaches zero.
  userInterfaceStyle: "automatic",
  newArchEnabled: true,
  ios: {
    bundleIdentifier: appIdentity.iosBundleIdentifier,
    supportsTablet: true,
  },
  android: { package: appIdentity.androidPackage },
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    [
      "expo-image-picker",
      {
        // Library only — no camera permission requested. Brand logos and quest
        // banners are prepared assets, not photos taken in the moment.
        photosPermission:
          "GoGoCash Admin uploads brand logos and quest banners from your photo library.",
        cameraPermission: false,
        microphonePermission: false,
      },
    ],
  ],
  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    adminWebUrl: process.env.EXPO_PUBLIC_ADMIN_WEB_URL,
    appEnv: process.env.EXPO_PUBLIC_APP_ENV,
    eas: {
      // @gogocash/gogocash-admin-native — created 2026-08-09 via `eas init`.
      // Distinct from the customer app's 0039c25f… project on purpose: sharing
      // it would mix admin builds into the customer channel namespace.
      projectId: "abaa52fb-b5f7-4927-8d6b-d9f92f1e4c2b",
    },
  },
});
