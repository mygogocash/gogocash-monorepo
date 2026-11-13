// Plain-JS dynamic Expo config (was app.config.ts). TypeScript 7 ships no JS
// compiler API, and @expo/require-utils prefers `require("typescript")` for
// .ts configs — under TS7 that resolves a version stub and crashes on
// `ts.ModuleKind`. A .js config skips the TS transpile path entirely.
// (Expo's native stripTypeScriptTypes fallback only engages when the
// typescript package is absent, which it never is here.) TypeScript therefore
// remains an intentional `expo.install.exclude`: it is a build-tool exception.
// React/React DOM and the validated FlashList and SVG versions are excluded
// for the same reason: Expo Doctor must not downgrade the versions already
// exercised by this monorepo (FlashList 2.3.2 vs bundled 2.0.2; React 19.2.8
// vs bundled 19.2.3). Safe-area ~5.9.1 now matches the SDK 58 matrix.

/** @typedef {import("expo/config").ConfigContext} ConfigContext */
/** @typedef {import("expo/config").ExpoConfig} ExpoConfig */

const appIdentity = {
  displayName: "GoGoCash",
  scheme: "gogocash",
  iosBundleIdentifier: "co.gogocash.app",
  androidPackage: "co.gogocash.app",
};

// Sign In with Apple entitlement for the App Store profile.
// true = Option A store IPA. GOGO HOLDING org enrollment completed and Apple
// Developer → Identifiers → co.gogocash.app now has Sign In with Apple enabled
// (founder, 2026-09-03), so the entitlement matches the App Store profile.
// `eas credentials -p ios` must have refreshed that profile before a build —
// the capability is not applied retroactively to an existing profile, and a
// stale one fails to SIGN rather than reporting a missing capability.
// Setting this back to false is the Option B fallback: it strips the
// entitlement so an IPA can still be signed against a profile without it.
const appleSignInEntitlementEnabled = true;

const workspaceRoot =
  process.env.GITHUB_WORKSPACE || process.cwd().replace(/\/apps\/app$/, "");

// Build-time switch for the web export (#4020). Only the exact value "static"
// turns on Expo Router static rendering: an HTML file per route through
// app/+html.tsx. Unset (production today) or any other value keeps the
// single-page export and leaves this config exactly as it was, so that build's
// output stays byte for byte the same. package.json export:web makes the same
// comparison to pick its post-export step.
const staticWebOutput = process.env.EXPO_WEB_OUTPUT === "static";

// Native Firebase (phone OTP via @react-native-firebase/auth) needs the
// platform config files at prebuild. They come from an EAS file secret
// (GOOGLE_SERVICES_JSON / GOOGLE_SERVICE_INFO_PLIST) or, outside production,
// a local file next to this config. Production must never fall back to the
// committed staging files; when its EAS file secret is missing the plugin and
// field are omitted, while the production pre-install gate fails the build.
const nodeFs = typeof require === "function" ? require("node:fs") : null;
const localConfigFile = (name) =>
  typeof __dirname === "string" && nodeFs?.existsSync(`${__dirname}/${name}`)
    ? `./${name}`
    : null;
const allowLocalFirebaseFiles =
  process.env.EXPO_PUBLIC_APP_ENV?.trim() !== "production";
const googleServicesAndroid =
  process.env.GOOGLE_SERVICES_JSON ??
  (allowLocalFirebaseFiles ? localConfigFile("google-services.json") : null);
const googleServicesIos =
  process.env.GOOGLE_SERVICE_INFO_PLIST ??
  (allowLocalFirebaseFiles
    ? localConfigFile("GoogleService-Info.plist")
    : null);
const nativeFirebaseEnabled = Boolean(
  googleServicesAndroid || googleServicesIos,
);

// Play Console 1.0.5: obfuscation 2% (floor 25%). Expo maps these flags to
// minifyEnabled / shrinkResources + proguard-android-optimize.txt
// (https://developer.android.com/topic/performance/app-optimization/enable-app-optimization#legacy-dsl-groovy).
const extraAndroidProguardRules =
  typeof __dirname === "string" && nodeFs?.existsSync(`${__dirname}/proguard-rules.extra.pro`)
    ? nodeFs.readFileSync(`${__dirname}/proguard-rules.extra.pro`, "utf8")
    : "";

// Preserves the original app.config.ts semantics: use a global require if the
// eval context provides one, else fall back to root-hoisted node_modules paths.
/** @type {{ resolve: (specifier: string) => string }} */
const requireShim = globalThis.require ?? {
  resolve: (specifier) => `${workspaceRoot}/node_modules/${specifier}`,
};

// Keep aligned with mobileAppConfig.envDefaults.accountDataSource ("backend").
// OTA publishes evaluate this file; a "fixtures" fallback here baked into
// update manifests whenever EAS production env omitted ACCOUNT_DATA_SOURCE
// and disabled live login ("Coming soon").
const envDefaults = {
  accountDataSource: "backend",
  // api-preview, not api-staging: the latter has no bound Railway service and
  // returns an edge 404 (2026-09-07, still true 2026-09-12). Preview is the
  // live non-production lane. Keep in sync with src/config/mobileAppConfig.ts.
  apiUrl: "https://api-preview.gogocash.co",
  appEnv: "staging",
  frontendUrl: "https://app-staging.gogocash.co",
};

// Resolve font assets via Node module resolution rather than a hardcoded
// "./node_modules/..." relative path. In the npm-workspaces monorepo the
// @expo-google-fonts/* packages hoist to the ROOT node_modules, so the old
// app-relative paths pointed at files that do not exist and the expo-font
// config plugin would embed zero fonts at native build time.
/** @param {string} specifier @returns {string} */
const fontPath = (specifier) => requireShim.resolve(specifier);

const dmSansFonts = {
  regular: fontPath(
    "@expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.ttf",
  ),
  medium: fontPath("@expo-google-fonts/dm-sans/500Medium/DMSans_500Medium.ttf"),
  semiBold: fontPath(
    "@expo-google-fonts/dm-sans/600SemiBold/DMSans_600SemiBold.ttf",
  ),
  bold: fontPath("@expo-google-fonts/dm-sans/700Bold/DMSans_700Bold.ttf"),
  extraBold: fontPath(
    "@expo-google-fonts/dm-sans/800ExtraBold/DMSans_800ExtraBold.ttf",
  ),
  black: fontPath("@expo-google-fonts/dm-sans/900Black/DMSans_900Black.ttf"),
};

const anuphanFonts = {
  regular: fontPath(
    "@expo-google-fonts/anuphan/400Regular/Anuphan_400Regular.ttf",
  ),
  medium: fontPath(
    "@expo-google-fonts/anuphan/500Medium/Anuphan_500Medium.ttf",
  ),
  semiBold: fontPath(
    "@expo-google-fonts/anuphan/600SemiBold/Anuphan_600SemiBold.ttf",
  ),
  bold: fontPath("@expo-google-fonts/anuphan/700Bold/Anuphan_700Bold.ttf"),
};

// Canonical EAS project (@gogocash/gogocash-mobile). Pinned so eas-cli commands
// that don't inject build-profile env — notably `eas submit` — still resolve the
// org project instead of trying to create a personal one. Same id committed in
// eas.json's per-profile EXPO_PUBLIC_EAS_PROJECT_ID.
const EAS_PROJECT_ID = "0039c25f-f88e-491d-8da9-85b8d6e66558";
const easProjectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;

/** Google iOS OAuth client id → reversed URL scheme for the Sign-In config plugin. */
const toGoogleIosUrlScheme = (iosClientId) => {
  const trimmed = iosClientId.trim();
  const suffix = ".apps.googleusercontent.com";
  if (trimmed.startsWith("com.googleusercontent.apps.")) {
    return trimmed;
  }
  if (trimmed.endsWith(suffix)) {
    return `com.googleusercontent.apps.${trimmed.slice(0, -suffix.length)}`;
  }
  return `com.googleusercontent.apps.${trimmed}`;
};

const googleWebClientId =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? "";
const googleIosClientId =
  process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() ?? "";
const googleIosUrlScheme = googleIosClientId
  ? toGoogleIosUrlScheme(googleIosClientId)
  : undefined;

const nativeOAuthProviders = new Set(
  (process.env.EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS ?? "")
    .split(",")
    .map((provider) => provider.trim().toLowerCase())
    .filter(Boolean),
);
const facebookAppId = process.env.EXPO_PUBLIC_FACEBOOK_APP_ID?.trim() ?? "";
const facebookClientToken =
  process.env.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN?.trim() ?? "";
const facebookNativeConfigured = Boolean(
  nativeOAuthProviders.has("facebook") && facebookAppId && facebookClientToken,
);
// Home-screen widgets (GoGoCash Wallet). Fail-closed and read when the config
// is evaluated: only the literal "1" puts the widget kinds into the native
// build. The same variable gates the JS writer (src/config/featureFlags.ts).
const isHomeWidgetsBuildEnabled = () =>
  process.env.EXPO_PUBLIC_ENABLE_HOME_WIDGETS === "1";
const lineChannelId = process.env.EXPO_PUBLIC_LINE_CHANNEL_ID?.trim() ?? "";
const lineNativeConfigured = Boolean(
  nativeOAuthProviders.has("line") && lineChannelId,
);
const admobAndroidAppId =
  process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID?.trim() ?? "";
const admobIosAppId = process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID?.trim() ?? "";

const facebookSignInPlugin = [
  "./plugins/withFacebookAndroidLogin",
  {
    advertiserIDCollectionEnabled: false,
    appID: facebookAppId,
    autoLogAppEventsEnabled: false,
    clientToken: facebookClientToken,
    displayName: appIdentity.displayName,
    isAutoInitEnabled: false,
    scheme: `fb${facebookAppId}`,
  },
];

const facebookIosSignInPlugin = ["./plugins/withFacebookIosLogin", facebookSignInPlugin[1]];

/** @type {string | [string, { iosUrlScheme: string }]} */
const googleSignInPlugin = googleIosUrlScheme
  ? [
      "@react-native-google-signin/google-signin",
      { iosUrlScheme: googleIosUrlScheme },
    ]
  : "@react-native-google-signin/google-signin";

const isProductionBuildProfile = [
  "production",
  "production-closed",
  "production-gogopass",
].includes(process.env.EAS_BUILD_PROFILE ?? "");
const isStoreAdsBuildProfile = [
  "closedtest",
  "beta",
  "production",
  "production-closed",
  "production-gogopass",
  "staging-gogopass",
].includes(process.env.EAS_BUILD_PROFILE ?? "");
const isGoGoPassNativeOnlyBuildProfile =
  process.env.EAS_BUILD_PROFILE === "production-gogopass";
// Every eas.json lane with store distribution (no `distribution: "internal"`,
// no dev client). android-manifest-hardening.test.ts derives the same set from
// eas.json, so a new store profile that is missing here fails CI.
const isStoreBuildProfile = [
  "closedtest",
  "beta",
  "production",
  "production-closed",
  "production-push-internal",
  "production-gogopass",
  "staging-gogopass",
].includes(process.env.EAS_BUILD_PROFILE ?? "");

/** @param {ConfigContext} context @returns {ExpoConfig} */
const enableGototrack =
  (process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK ??
    (isProductionBuildProfile ||
    (process.env.EXPO_PUBLIC_APP_ENV ?? envDefaults.appEnv) === "production"
      ? "0"
      : "1")) === "1";

const mobileExpoConfig = ({ config }) => ({
  ...config,
  name: appIdentity.displayName,
  slug: "gogocash-mobile",
  scheme: appIdentity.scheme,
  // 0.7.0: adds the expo-observe native module (EAS Observe startup/navigation
  // metrics). A NEW RUNTIME: 0.6.x binaries do not contain the ExpoObserve module,
  // and app/_layout.tsx calls Observe.configure() at MODULE SCOPE — before any
  // screen mounts — so OTA-ing this JS to 0.6.x would fault app-wide on launch.
  // Same failure shape as the 0.4.0 expo-glass-effect entry below. Both stores
  // need a fresh native build; this cannot ship as an update.
  // 0.6.0: adds react-native-fbsdk-next so Android Facebook sign-in uses the
  // Facebook Android SDK required by Meta instead of RNFirebase's unsupported
  // hosted popup. Existing 0.5.x binaries do not contain that native bridge;
  // this release requires a fresh native build and a separate OTA runtime.
  // 0.5.1: quarantines the 0.5.0 lineage after the launch-crash revert
  // (PR #1715, react-native 0.86.2 -> 0.86.0 + safe-area-context 5.8.1 ->
  // 5.8.0). Native ABI changed while `version` stayed 0.5.0, which runtime-
  // aliased two incompatible native surfaces: the fixed binaries would have
  // background-downloaded the already-published 0.5.0 update (JS exported
  // from the 0.86.2 tree) and run it against 0.86.0 native — the exact
  // mixed-version fault the revert removes. The crashing vc69/build-12
  // binaries stay on the dead-end 0.5.0 runtime and can never receive
  // 0.5.1 JS.
  // 0.5.0: adds the RevenueCat native purchase SDK. Existing 0.4.x binaries do
  // not contain its StoreKit / Play Billing bridge, so this release requires a
  // fresh native build and must not be delivered to them by OTA.
  // 0.4.0: adds the expo-glass-effect native module (iOS 26 Liquid Glass on the
  // bottom nav). A NEW RUNTIME: 0.3.x binaries do not contain that module, and
  // CustomerMobileBottomNav calls isLiquidGlassAvailable() at module scope on every
  // screen, so OTA-ing this JS to 0.3.x would fault app-wide. Both stores need a
  // fresh native build; this cannot ship as an update.
  // 0.3.2: adds the RNFB Auth iOS callback plugin for phone reCAPTCHA returns.
  // 0.3.1: isolates the production closed-test cohort from the dirty 0.3.0
  // production OTA lineage. Do not lower this without an explicit OTA rollback
  // plan: runtimeVersion follows appVersion.
  // 0.3.0: adds Google Sign-In native module (dormant until EXPO_PUBLIC_GOOGLE_*_CLIENT_ID).
  // 0.2.0: adds the @react-native-firebase native module (phone OTP) — a new
  // runtime; 0.1.0 binaries must not receive this JS.
  // 0.9.0: native dependency versions moved under #1961 — expo 57.0.10->57.0.11,
  // react-native-reanimated 4.5.1->4.5.3, react-native-worklets 0.10.1->0.11.3,
  // react-native-purchases 10.6.0->10.7.0. No NEW native module this time, but
  // the existing ones changed native code, and that is the same hazard: JS
  // exported from this tree is compiled against the new native surfaces, so
  // OTA-ing it to a 0.8.0 binary runs it against the old ones. That is exactly
  // the mixed-version fault documented at 0.5.1 below, which shipped a launch
  // crash. runtimeVersion follows appVersion, so bumping here is what keeps the
  // two lineages apart — a native dependency bump needs this even when the
  // module list is unchanged.
  //
  // react-native-screens deliberately did NOT move: it stays pinned at 4.26.2
  // by the guard in expo-go-compatibility.test.ts, which records the Fabric
  // shadow-tree launch crash (PR #1715) and requires a device-verified build
  // before it advances.
  //
  // 0.8.0: adds the expo-apple-authentication native module for Sign in with
  // Apple (App Review 4.8). A new native module means 0.7.0 binaries must never
  // receive this JS — they have no Apple module to call, so the button would
  // render and then fault. runtimeVersion follows appVersion, which is what
  // keeps that from happening.
  // 1.0.13: Expo SDK 58.0.22 and React Native 0.88.1 (#5161), so @expo/cli no
  // longer pulls zod 3 (CVE-2023-54404). expo 58.0.7->58.0.22, expo-modules-core
  // 58.0.15->58.0.29, expo-modules-jsi 58.0.10->58.0.21, expo-asset, expo-constants,
  // expo-file-system and expo-font moved, react-native 0.88.0-rc.4->0.88.1 and
  // hermes-compiler 260318099.0.4->.0.5, and eight Expo modules moved onto the
  // SDK matrix. expo-status-bar 58.0.4 adds an iOS native module
  // (ExpoStatusBar); the rest is changed native code: the 0.9.0 hazard above.
  // runtimeVersion follows appVersion, so this bump keeps the new JS off 1.0.12
  // binaries. No 1.0.13 release binary may be built before the packages pending
  // in expo-sdk-alignment.json are aligned: a later alignment would change
  // native code inside 1.0.13. The eas-build-pre-install and
  // eas-build-post-install scripts in package.json run
  // scripts/check-expo-sdk-alignment.mjs, which refuses those builds.
  // 7 Nov 2026, still 1.0.13 (no 1.0.13 release binary existed yet): the 14
  // pending packages moved onto the matrix, among them expo-router
  // 58.0.17->58.0.29, expo-updates 58.0.15->58.0.20, expo-notifications
  // 58.1.2->58.1.7 and react-native-screens 4.28.0->4.30.1. Two proofs in
  // expo-sdk-alignment.json gated the first 1.0.13 release builds: the
  // Android Expo Modules v2 runtime smoke, and a device check of tabs,
  // stacks, modals and deep links for screens 4.30.1 on iOS and Android.
  // Both are recorded on #5161 and their entries deleted.
  // 1.0.12: production builds turn native Facebook Login on (owner, 2026-10-24):
  // EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS gains `facebook`, and with the Meta App
  // ID and client token set, withFacebookIosLogin / withFacebookAndroidLogin
  // write their Info.plist and manifest keys. A 1.0.11 binary links the Meta
  // SDK (so the JS probe passes) but was built WITHOUT those keys, so JS that
  // shows the Facebook button must never OTA onto it: it would render and then
  // fault inside Meta's login. runtimeVersion follows appVersion, which keeps
  // the two lineages apart. Ship today's work to 1.0.11 by OTA before this lands.
  // 1.0.11: Expo SDK 58 stable (58.0.0-preview.3 -> ~58.0.7), React Native
  // 0.88.0-rc.0 -> rc.4 and Sentry 7.11 -> 8.28, with the matching expo-*
  // native module bumps. iOS gains the native LINE Login and Facebook Limited
  // Login config plugins (withLineIosLogin, withFacebookIosDeferredInit,
  // withFacebookIosLogin) plus withFirebaseConfigureIos and
  // withRecaptchaEnterpriseIos. A 1.0.10 binary has none of these, so this JS
  // must never OTA onto it; the JS also probes for the LINE and Meta SDKs and
  // keeps those buttons hidden on binaries up to 1.0.10.
  // 1.0.10: adds the local play-integrity Android module (Kotlin, plus
  // com.google.android.play:integrity 1.6.0). JS from this tree calls its
  // requestToken/showDialog; a 1.0.9 binary has no such module, so this JS
  // must never OTA onto it. The helper already degrades to "no headers" when
  // the bridge is absent, but the runtime split keeps the lineages honest.
  // Server-side PLAY_INTEGRITY_MODE stays off until the new binary is out.
  // The same binary adds the local secure-window Android module (JS no-ops
  // without it) and manifest-level hardening: app-owned backup rules, a
  // release network security config, narrowed FileProvider paths, and the
  // blocked overlay permission.
  // 1.0.9: adds the expo-widgets iOS Live Activity extension target
  // (ExpoWidgetsTarget) plus the expo-widgets / @expo/ui native modules, and
  // puts `com.apple.security.application-groups` on BOTH the app and the
  // extension. 1.0.8 binaries contain no extension and no app group, so this
  // JS must never OTA onto them: the click-out card would silently no-op and
  // the group-scoped entitlement would be absent. runtimeVersion follows
  // appVersion, which is what keeps the lineages apart. Requires a native
  // rebuild AND the App Group + `co.gogocash.app.LiveActivity` App ID to exist
  // in the Apple portal first — a profile issued before those capabilities
  // fails to SIGN rather than reporting a missing capability.
  // 1.0.8: iOS AdMob rewarded SDK + ATT + SKAdNetwork (#2363 reversal). 1.0.7
  // iOS binaries exclude react-native-google-mobile-ads from autolinking and
  // have no GADApplicationIdentifier / ATT keys. runtimeVersion follows
  // appVersion so this JS never OTAs onto them.
  // 1.0.7: turns the Sign in with Apple entitlement on (Option A → the App
  // Store profile now carries `com.apple.developer.applesignin`). No new native
  // module — expo-apple-authentication has shipped in every binary since 0.8.0 —
  // but `extra.appleSignInEntitlementEnabled` rides along in the OTA payload,
  // and a 1.0.6 binary was signed WITHOUT the entitlement. OTA-ing this JS onto
  // one would advertise the Apple button and then fault inside `signInAsync`;
  // `isAvailableAsync()` cannot catch it because it answers "does this OS
  // support Apple Sign In", not "does this IPA hold the entitlement". Bumping
  // the version is what keeps the two signing lineages apart. Restoring Apple
  // also restores Google on iOS — they are coupled by Guideline 4.8.
  // 1.0.6: Android AdMob rewarded SDK + stop stripping AD_ID (#2309/#2310).
  // 1.0.7 still excluded the module from iOS autolinking. 1.0.5 binaries do not
  // contain play-services-ads; runtimeVersion follows appVersion so this JS
  // never OTAs onto them.
  // 1.0.5: adds the expo-notifications native module. 1.0.4 binaries do not
  // contain it; runtimeVersion follows appVersion so this JS never OTAs onto
  // them. A native EAS rebuild is required before publishing this runtime.
  // 1.0.4: adds expo-document-picker so GoGoSpend can pick CSV/XLS/slip
  // files in the store binary. 1.0.3 binaries do not contain that module;
  // runtimeVersion follows appVersion so this JS never OTAs onto them.
  // 1.0.3: adds @xmartlabs/react-native-line (Android LINE Login SDK). Existing
  // 1.0.2 binaries do not contain that TurboModule; OTA-ing this JS to them
  // would show a LINE button that then faults. runtimeVersion follows
  // appVersion, which is what keeps the two lineages apart. iOS autolinking
  // excludes the module until Sign in with Apple is on (Guideline 4.8).
  // 1.0.2: CFBundleShortVersionString must exceed the closed 0.9.0 train.
  // ASC already has 1.0.2 Prepare for Submission; 0.9.0 (26) was rejected
  // (Apple 90062 / 90186). runtimeVersion follows appVersion, so this also
  // isolates OTA from 0.9.0 binaries.
  version: "1.0.13",
  // OTA: native builds with the same app version receive eas update bundles.
  // `production-gogopass` is the exact exception: native release only until
  // its dedicated channel has guarded branch + RevenueCat environment tooling.
  // Bump `version` when native code or config plugins change.
  runtimeVersion: {
    policy: "appVersion",
  },
  ...(easProjectId
    ? {
        updates: {
          enabled: !isGoGoPassNativeOnlyBuildProfile,
          url: `https://u.expo.dev/${easProjectId}`,
          checkAutomatically: "ON_LOAD",
          fallbackToCacheTimeout: 0,
        },
      }
    : {}),
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: appIdentity.iosBundleIdentifier,
    supportsTablet: false,
    // Sign in with Apple (App Review 4.8). The expo-apple-authentication config
    // plugin turns this into the `com.apple.developer.applesignin` entitlement at
    // prebuild — do NOT hand-write an `entitlements` key here.
    //
    // This must be matched by the capability being enabled on `co.gogocash.app`
    // in the Apple Developer console. If it is not, the entitlement in the binary
    // does not match the provisioning profile and the build fails to SIGN, which
    // is a confusing place to discover a console setting.
    usesAppleSignIn: appleSignInEntitlementEnabled,
    // Standard HTTPS / OS crypto only — export-compliance boolean for ASC.
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
    privacyManifests: {
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising",
            "NSPrivacyCollectedDataTypePurposeAnalytics",
          ],
          NSPrivacyCollectedDataTypeTracking: true,
        },
        {
          NSPrivacyCollectedDataType:
            "NSPrivacyCollectedDataTypeAdvertisingData",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising",
          ],
          NSPrivacyCollectedDataTypeTracking: true,
        },
      ],
      NSPrivacyTracking: true,
      NSPrivacyTrackingDomains: [
        "pagead2.googlesyndication.com",
        "googleads.g.doubleclick.net",
        "www.googleadservices.com",
        "www.googlesyndication.com",
      ],
    },
    ...(googleServicesIos ? { googleServicesFile: googleServicesIos } : {}),
    // `gogocash.co` is the host people actually type, copy from the address bar,
    // and paste into chat — so shared links land there, not on app.gogocash.co.
    // Claiming it is what lets those open the app instead of a browser tab.
    // /.well-known/apple-app-site-association claims every path (`*`) for
    // N66J8AA6TA.co.gogocash.app, matching Android's handle_all_urls grant, so
    // smart links like /q/<quest>, /s/<shop> and /i/<code> open the app too.
    // A change here still needs a new native build: associatedDomains is
    // compiled into the binary and cannot go out OTA.
    associatedDomains: [
      "applinks:app.gogocash.co",
      "applinks:app-staging.gogocash.co",
      "applinks:gogocash.co",
    ],
  },
  android: {
    adaptiveIcon: {
      backgroundColor: "#00CC99",
      backgroundImage: "./assets/adaptive-icon-bg.png",
      foregroundImage: "./assets/adaptive-icon.png",
    },
    // Android App Links: opens https://app.gogocash.co and https://gogocash.co
    // links in the app. autoVerify requires /.well-known/assetlinks.json on each
    // host carrying the Play App Signing SHA-256 (see
    // docs/PLAYSTORE_LAUNCH.md §App Links). That file now carries the production
    // Play App Signing SHA-256 for co.gogocash.app (#1966). Staging package
    // coverage is a separate statement if app-staging links need to verify.
    //
    // `gogocash.co` is listed alongside the app host because it is the domain
    // shared in practice; claiming one without the other would make apex links
    // open the app on iOS (associatedDomains) but not Android, which is worse
    // than claiming neither.
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        category: ["BROWSABLE", "DEFAULT"],
        data: [
          { scheme: "https", host: "app.gogocash.co" },
          { scheme: "https", host: "app-staging.gogocash.co" },
          { scheme: "https", host: "gogocash.co" },
        ],
      },
    ],
    package: appIdentity.androidPackage,
    // The Expo template's main manifest declares "display over other apps";
    // no release feature uses it. The template's debug manifest re-declares
    // it, so dev tooling keeps it. RECEIVE_BOOT_COMPLETED stays: it belongs to
    // expo-notifications / WorkManager.
    blockedPermissions: ["android.permission.SYSTEM_ALERT_WINDOW"],
    // Play IME inset contract: keep adjustResize so the keyboard does not cover
    // inputs once edge-to-edge is on (Android 15+ / RN 0.86).
    softwareKeyboardLayoutMode: "resize",
    ...(googleServicesAndroid
      ? { googleServicesFile: googleServicesAndroid }
      : {}),
  },
  web: {
    bundler: "metro",
    // No key at all unless the export is static (see staticWebOutput).
    ...(staticWebOutput ? { output: "static" } : {}),
    // Fallback only: Expo skips generating a favicon when public/favicon.ico
    // exists (that committed file is the canonical tab icon for every device).
    favicon: "./assets/nav/logo.png",
    // Apex Thai SERP primary; OG titles remain English for global shares.
    lang: "th",
    name: "GoGoCash — Earn Cashback on Every Spend",
    shortName: appIdentity.displayName,
  },
  // Web only (#4148): split the first JavaScript download per route instead of
  // one `__common` file every page loads first. Expo applies it only to client
  // web exports, so native bundles and EAS updates are unchanged. Needs expo
  // >= 58.0.8, @expo/cli >= 58.1.7 and @expo/metro-config >= 58.0.12; below
  // those Expo ignores it or the page renders blank.
  // scripts/check-web-chunks.mjs fails the web export if Expo falls back.
  experiments: {
    chunking: { mode: "granular" },
  },
  plugins: [
    "expo-document-picker",
    /*
     * The slip camera in GoGoSpend's add panel (2026-09-11). The strings are
     * the iOS usage descriptions — App Review rejects a build that asks for the
     * camera roll without saying why, and `microphonePermission: false` keeps
     * RECORD_AUDIO off the Android manifest: this app never records video, and
     * an unexplained microphone permission is its own Play review question.
     */
    [
      "expo-image-picker",
      {
        cameraPermission:
          "GoGoCash uses the camera so you can photograph a payment slip and let GoGoSpend read the amount.",
        microphonePermission: false,
        photosPermission:
          "GoGoCash uses your photos so you can pick a payment slip and let GoGoSpend read the amount.",
      },
    ],
    // firebase-ios-sdk pods (pulled by autolinking from package.json even when
    // the RNFB plugin below is omitted) cannot integrate as static LIBRARIES —
    // their ObjC deps define no modules — so every iOS build needs static
    // FRAMEWORKS. Unconditional on purpose.
    [
      "expo-build-properties",
      {
        // Pin Play's target-API compliance explicitly (Play requires 35+;
        // RN 0.88 / SDK 58 compile against 37, target stays 36).
        android: {
          compileSdkVersion: 37,
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          extraProguardRules: extraAndroidProguardRules,
          targetSdkVersion: 36,
        },
        ios: { useFrameworks: "static" },
      },
    ],
    // react-native-firebase 26 defaults to SPM for firebase-ios-sdk, which only
    // ships dynamic products and therefore cannot combine with the static
    // frameworks above — `pod install` refuses outright. Re-emit the vendor's
    // CocoaPods-only Podfile global on every prebuild. Unconditional for the
    // same reason as the entry above: autolinking pulls the firebase pods
    // regardless of nativeFirebaseEnabled.
    "./plugins/withRNFirebaseDisableSPM",
    // Native Firebase default-app init (phone OTP) — only when a google
    // services file is available (see nativeFirebaseEnabled above).
    ...(nativeFirebaseEnabled
      ? [
          "@react-native-firebase/app",
          // Required on iOS phone auth: installs the encoded Firebase callback
          // URL scheme and AppDelegate openURL handler used by reCAPTCHA
          // fallback. Without it Expo Router receives the callback as an
          // application route and renders its Unmatched Route screen.
          // Under Expo 58's scene life cycle the router still sees that URL;
          // app/+native-intent.tsx drops it.
          "@react-native-firebase/auth",
          // Expo 58 moved React Native's start into SceneDelegate, so the
          // vendor plugin above can no longer find where to put
          // FirebaseApp.configure(); this puts it back.
          "./plugins/withFirebaseConfigureIos",
          // Phone auth runs a reCAPTCHA Enterprise check on iOS; without the SDK
          // it fails with "The reCAPTCHA SDK is not linked to your app".
          "./plugins/withRecaptchaEnterpriseIos",
        ]
      : []),
    // Native OTA: wires updates.url + runtimeVersion into Android/iOS manifests at prebuild.
    // Also applied automatically by EAS prebuild (versionedExpoSDKPackages); explicit entry
    // keeps OTA intent visible and ensures config survives custom prebuild flows.
    "expo-updates",
    // APNs entitlements / Android notification channel. Autolinking ships the
    // native module; the plugin is what writes iOS remote-notification support
    // into the IPA. Background silent pushes stay off (default).
    "expo-notifications",
    // Static output only: without `sitemap: false` the generated /_sitemap
    // route exports as a crawlable _sitemap.html. The single-page build keeps
    // the plain entry, so its config and bundle are unchanged.
    staticWebOutput ? ["expo-router", { sitemap: false }] : "expo-router",
    // iOS Live Activity (click-out session card) and the GoGoCash Wallet
    // home-screen widget. Generates the ExpoWidgetsTarget app-extension at
    // prebuild; a Live Activity's UI cannot live in an Expo local module, which
    // autolinks as a pod inside the APP target.
    //
    // The Live Activity needs no `widgets` entry: the generated WidgetBundle
    // always terminates with `WidgetLiveActivity()`, after any home-screen
    // widgets, so adding GoGoCashWallet below keeps the click-out card as it
    // was. Every `widgets` entry needs `ios.supportedFamilies`; one without it
    // generates an invalid target that fails to build. The extension keeps its
    // `co.gogocash.app.LiveActivity` identifier even though it now hosts a
    // home-screen widget too: renaming it would need a new App ID and profile.
    //
    // GoGoCashWallet (designs A1/A2 on iOS, N1 on Android; owner approval
    // 2026-10-22). Layouts: src/widgets/walletWidget.{ios,android}.tsx; the app
    // writes its props through src/widgets/widgetWriter.ts. `name` must match
    // the `createWidget` call. `initialLayout` lets the widget render the
    // signed-out card before the app has been opened; expo-widgets builds that
    // registry at native build time with a Metro config that resolves relative
    // imports only, which is why walletWidgetInitialProps.ts imports nothing.
    // `enableAndroid` is what adds the Android widget at all (expo-widgets
    // 58.0.15 defaults it to false); Android widgets are pushed by the app
    // (updatePeriodMillis 0) and, in 58.0.15, cannot open the app on tap.
    //
    // This is native configuration: it needs a native rebuild (prebuild plus a
    // new binary) on both platforms and cannot reach devices over the air.
    // runtimeVersion follows appVersion. The JavaScript side is safe to run on
    // a binary without the widget (the writer's pushes are then no-ops), so the
    // widget alone does not force a new runtime, but `version` must still move
    // with the release that ships it, as for every native change above.
    //
    // `enablePushNotifications` stays OFF. Updates are local-only (the app
    // process starts/updates/ends the activity); turning it on would add an
    // aps-environment entitlement we do not need and would have to justify in
    // App Review.
    //
    // Both identifiers are explicit rather than defaulted so they are greppable
    // and match the Apple Developer portal exactly. The group entitlement is
    // written to BOTH the app and the extension, and cannot be opted out of.
    [
      "expo-widgets",
      {
        bundleIdentifier: "co.gogocash.app.LiveActivity",
        groupIdentifier: "group.co.gogocash.app",
        // Native widget kinds only on lanes that turn the flag on (eas.json
        // pins "1" for the development client only), so release binaries
        // build exactly as before: no GoGoCash widget in the gallery and no
        // Android widget receiver, until a lane is switched on.
        ...(isHomeWidgetsBuildEnabled() ? { enableAndroid: true } : {}),
        widgets: isHomeWidgetsBuildEnabled()
          ? [
              {
                name: "GoGoCashWallet",
                displayName: "GoGoCash Wallet",
                description:
                  "Your cashback ready to withdraw and what is still pending, at a glance.",
                ios: {
                  supportedFamilies: ["systemSmall", "systemMedium"],
                  initialLayout: "src/widgets/walletWidget.ios.tsx",
                },
                android: {
                  // 2×2 cells on Android 12+. The dp floor is for Android 11 and
                  // lower, kept under Android's 2-cell estimate (130dp wide in
                  // portrait, 117dp tall in landscape) so it still fits two cells.
                  minWidth: 110,
                  minHeight: 110,
                  targetCellWidth: 2,
                  targetCellHeight: 2,
                  // N1 is drawn for 2×2 only; a resized card would stretch it.
                  resizeMode: "none",
                  initialLayout: "src/widgets/walletWidget.android.tsx",
                },
              },
            ]
          : [],
      },
    ],
    "@sentry/react-native",
    "@react-native-community/datetimepicker",
    "expo-image",
    "expo-localization",
    // Option B omits the vendor plugin — it ALWAYS writes
    // `com.apple.developer.applesignin` regardless of `ios.usesAppleSignIn`
    // (expo/expo#12927). Residual entitlement is stripped at the end of this
    // array via withOptionalAppleSignInEntitlement.
    ...(appleSignInEntitlementEnabled ? ["expo-apple-authentication"] : []),
    // #1870 — the options form ONLY to replace the vendor's default Face ID
    // string. Listing the plugin bare still writes NSFaceIDUsageDescription
    // into every IPA (withSecureStore.js hardcodes "Allow $(PRODUCT_NAME) to
    // access your Face ID biometric data."), so this is not a new permission —
    // it is a wrong explanation being corrected. Apple asks the string to say
    // WHY, and the vendor default says only WHAT.
    //
    // Info.plist is written at prebuild, so this cannot reach devices over OTA;
    // it needs a store build, the same constraint as `associatedDomains` above.
    // Not localised: Info.plist strings go through InfoPlist.strings, which
    // `translateCopy` does not cover, so a th-TH device shows this English
    // until that mechanism is added.
    [
      "expo-secure-store",
      {
        // Android backup rules are app-owned (withAndroidBackupRules below).
        configureAndroidBackup: false,
        faceIDPermission:
          "GoGoCash uses Face ID to unlock your saved sign-in so you do not have to sign in again.",
      },
    ],
    // Nothing app-private goes to cloud backup or device-to-device transfer.
    "./plugins/withAndroidBackupRules",
    // Release variant only: cleartext off, system CAs, Certificate Transparency.
    // Debug variants keep the template's Metro cleartext allowance.
    "./plugins/withReleaseNetworkSecurityConfig",
    // Library FileProviders map only the directories they actually share.
    "./plugins/withNarrowFileProviderPaths",
    [
      "expo-font",
      {
        ios: {
          fonts: [
            ...Object.values(dmSansFonts),
            ...Object.values(anuphanFonts),
          ],
        },
        android: {
          fonts: [
            {
              fontFamily: "DM Sans",
              fontDefinitions: [
                { path: dmSansFonts.regular, weight: 400 },
                { path: dmSansFonts.medium, weight: 500 },
                { path: dmSansFonts.semiBold, weight: 600 },
                { path: dmSansFonts.bold, weight: 700 },
                { path: dmSansFonts.extraBold, weight: 800 },
                { path: dmSansFonts.black, weight: 900 },
              ],
            },
            {
              fontFamily: "Anuphan",
              fontDefinitions: [
                { path: anuphanFonts.regular, weight: 400 },
                { path: anuphanFonts.medium, weight: 500 },
                { path: anuphanFonts.semiBold, weight: 600 },
                { path: anuphanFonts.bold, weight: 700 },
              ],
            },
          ],
        },
      },
    ],
    "expo-status-bar",
    [
      "expo-splash-screen",
      {
        // Launch screen option D, Home band (owner, 2026-10-18; canvas "GoGoCash
        // splash redesign options"). Native paints one colour, so the ground is
        // the band's middle stop #009D78 (white GO reads 3.4:1 on it, against
        // 2.1:1 on the old #00CC99); the gradient arrives in-app
        // (src/launch/LaunchReveal.tsx). Same in dark mode: the band is already
        // deep enough.
        //
        // assets/splash-go-mark.png is the white GO mark alone on a transparent
        // ground, the soft edge and drop shadow baked in. That ends the old seam
        // (assets/splash.png was a rounded green tile on a flat fill).
        // imageWidth must equal LAUNCH_MARK_WIDTH in src/launch/launchRevealModel.ts,
        // or the hand-off to the in-app overlay jumps.
        backgroundColor: "#009D78",
        image: "./assets/splash-go-mark.png",
        imageWidth: 195,
        resizeMode: "contain",
      },
    ],
    // GoGoTrack declares PACKAGE_USAGE_STATS — a Play RESTRICTED permission
    // (declaration form + high rejection risk). Store builds ship WITHOUT it;
    // EXPO_PUBLIC_ENABLE_GOTOTRACK=1 (default for non-production envs) keeps
    // it in dev/staging builds. ALWAYS applied: when disabled the plugin
    // force-strips the permissions + specialUse service that the local
    // gototrack-detector module's library manifest would otherwise merge in
    // at Gradle time (Play FGS-declaration trigger, found on the vc42 AAB).
    ["./plugins/withGototrackUsageAccess", { enabled: enableGototrack }],
    // Persist store ABI trim into gradle.properties when the EAS env is set
    // (#1131) — ORG_GRADLE_PROJECT_* alone left expo-updates building x86.
    "./plugins/withReactNativeArchitectures",
    // Depot Gradle remote cache (#1131 Phase 2). Token-gated: missing DEPOT_TOKEN
    // disables the remote layer without failing the build. Prefer EAS_GRADLE_CACHE
    // on cloud EAS until Gate 1 misses; this plugin is the challenger + local lane.
    "./plugins/withDepotBuildCache",
    // Native Google Sign-In (dormant until EXPO_PUBLIC_GOOGLE_*_CLIENT_ID are set).
    // Always registered so the native module ships; iosUrlScheme only when iOS client id is set.
    googleSignInPlugin,
    // Meta requires its own SDK for native Facebook Login: the Android SDK, and
    // on iOS nonce-bound Limited Login (owner, 2026-10-19). Keep both absent
    // unless the provider and both public SDK values are deliberately
    // configured; production preflight enforces completeness.
    // Auto-init, app-event logging, and advertiser-id collection stay OFF. The
    // unconditional privacy plugin below also removes Meta's process-start
    // initializer on Android; a local Expo module performs sdkInitialize +
    // fullyInitialize only after GoGoCash's consent gates (or to settle durable
    // logout debt). iOS starts the SDK the same way, after consent.
    ...(facebookNativeConfigured ? [facebookSignInPlugin, facebookIosSignInPlugin] : []),
    // iOS autolinks react-native-fbsdk-next whether or not Facebook is
    // configured; its Expo AppDelegate subscriber would start Meta's SDK at
    // every launch. This rewrites it so nothing starts before consent.
    "./plugins/withFacebookIosDeferredInit",
    // LINE Android SDK package visibility (jp.naver.line.android). The vendor's
    // own Expo plugin is never applied (it cannot patch the Expo 58
    // AppDelegate); these two are ours. Channel ID is passed to Line.setup() at
    // runtime, not compiled into the manifest or Info.plist.
    ...(lineNativeConfigured ? ["./plugins/withLineAndroidLogin"] : []),
    // iOS LINE Login (owner, 2026-10-19): the line3rdp URL scheme, lineauth2
    // query, and the AppDelegate hand-off. Offered only behind Sign in with Apple.
    ...(lineNativeConfigured ? ["./plugins/withLineIosLogin"] : []),
    // Android autolinks @xmartlabs/react-native-line whether or not LINE is
    // configured, and 6.0.1 does not compile against React Native 0.88.
    "./plugins/withLineLoginActivityAccessor",
    // Facebook's Android libraries declare Privacy Sandbox audience
    // permissions and a process-start initializer even when collection is
    // disabled. Force-remove those from every merged Android manifest. Do not
    // strip com.google.android.gms.permission.AD_ID — AdMob needs it, and an
    // app-level tools:node="remove" is app-wide (#2309 / #2215).
    [
      "./plugins/withFacebookStorePrivacy",
      { facebookLoginConfigured: facebookNativeConfigured },
    ],
    // AdMob APPLICATION_ID. Local plugins (not the vendor plugin) so Android
    // keeps AD_ID + fail-closed sample fallback, and iOS gets ATT / SKAdNetwork
    // with the same requireAppId contract. Production EAS fails closed without
    // the platform App ID.
    [
      "./plugins/withRewardedAdsAndroid",
      {
        androidAppId: admobAndroidAppId,
        requireAppId:
          isStoreAdsBuildProfile ||
          isProductionBuildProfile ||
          (process.env.EXPO_PUBLIC_APP_ENV ?? envDefaults.appEnv) ===
            "production",
      },
    ],
    [
      "./plugins/withRewardedAdsIos",
      {
        iosAppId: admobIosAppId,
        requireAppId:
          isStoreAdsBuildProfile ||
          isProductionBuildProfile ||
          (process.env.EXPO_PUBLIC_APP_ENV ?? envDefaults.appEnv) ===
            "production",
      },
    ],
    [
      "expo-tracking-transparency",
      {
        userTrackingPermission:
          "GoGoCash uses your advertising identifier to show and measure rewarded video ads.",
      },
    ],
    // Play Console 81 (0.9.0): edge-to-edge on pre-15 Android, androidx
    // EdgeToEdge.enable, and no portrait/resize locks on large screens.
    // Native prebuild only — cannot OTA. iPhone stays portrait via
    // `orientation` above; this plugin unlocks Android in finalized.
    "./plugins/withPlayAndroidWindow",
    // LAST: strip or keep applesignin after any vendor/autolinked plugin.
    [
      "./plugins/withOptionalAppleSignInEntitlement",
      { enabled: appleSignInEntitlementEnabled },
    ],
    // Registered explicitly (it used to be auto-applied) so store builds can
    // drop the generated `exp+<slug>` deep-link scheme: release builds carry no
    // dev launcher, so nothing handles it. Kept last so its manifest mod still
    // runs before the other app plugins, as the auto-applied copy did.
    ["expo-dev-client", { addGeneratedScheme: !isStoreBuildProfile }],
  ],
  extra: {
    accountDataSource:
      process.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE ??
      envDefaults.accountDataSource,
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? envDefaults.apiUrl,
    appEnv: process.env.EXPO_PUBLIC_APP_ENV ?? envDefaults.appEnv,
    frontendUrl:
      process.env.EXPO_PUBLIC_FRONTEND_URL ?? envDefaults.frontendUrl,
    googleWebClientId,
    googleIosClientId,
    // Mirrors `ios.usesAppleSignIn`. JS reads this so iOS never advertises
    // Apple/Google when the entitlement is off (`isAvailableAsync` only checks
    // the OS, not the app entitlement — without this, Option B would flash a
    // 4.8-illegal Google-alone path).
    appleSignInEntitlementEnabled,
    posthogHost: process.env.EXPO_PUBLIC_POSTHOG_HOST ?? "",
    // Mirrors the alias chain in src/config/env.ts, trim included: `||` rather
    // than `??` so an env var present but empty falls through to the EAS-side
    // name, and `.trim()` so a whitespace-only value does the same instead of
    // shadowing the alias with a key the client treats as falsy anyway.
    posthogKey:
      process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim() ||
      process.env.EXPO_PUBLIC_POSTHOG_API_KEY?.trim() ||
      "",
    gaMeasurementId: process.env.EXPO_PUBLIC_GA4_MEASUREMENT_ID ?? "",
    sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN ?? "",
    eas: {
      projectId:
        process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim() || EAS_PROJECT_ID,
    },
  },
});

module.exports = mobileExpoConfig;
