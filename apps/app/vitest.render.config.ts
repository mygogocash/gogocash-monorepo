import path from "node:path";
import { defineConfig } from "vitest/config";

// Render-test harness (audit item #2): proves routed screens/components mount
// without throwing — coverage the source-string *.test.ts suite cannot give.
// React Native is Flow-typed and cannot be parsed by vitest, so we alias it to
// react-native-web (compiled JS) and render to a happy-dom DOM via
// @testing-library/react. Kept in a SEPARATE config + *.render.test.tsx glob so
// the source-string suite (vitest.config.ts) stays untouched.
//
// Array alias form (not object) so we can use a regex for phosphor: the icon
// adapter imports ~90 deep default paths (phosphor-react-native/lib/module/
// icons/<Name>) that ship unresolvable ESM, so every phosphor path maps to one
// stub. Order matters — first match wins; the more specific package aliases come
// before the broad "@mobile" source alias.
const stub = (file: string) =>
  path.resolve(__dirname, "./src/test-support", file);

export default defineConfig({
  root: __dirname,
  test: {
    // Render tests exercise screens WITHOUT a network, so they need the fixture
    // account data source. They used to inherit it from `envDefaults`, which
    // meant the production default had to stay "fixtures" for the suite to pass —
    // exactly the fail-open that let a deploy serve mock money. Setting it here
    // makes the test dependency explicit and frees the runtime default to be
    // "backend" (see src/config/mobileAppConfig.ts).
    env: {
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "fixtures",
      // Builds default to the new design when this is unset (owner, 2026-10-23).
      // The suite pins the old design so each test opts into the pieces it
      // covers; `none` is the explicit opt-out, and a test resets to it.
      EXPO_PUBLIC_DESIGN_MIX: "none",
    },
    environment: "happy-dom",
    // Vitest defaults to a 5s test budget. These tests MOUNT whole screens of a
    // ~5.8k-module app, so 5s leaves almost no headroom: on a machine that is
    // also running Metro and an iOS simulator — the normal state for a mobile
    // dev — tests land either side of the line and a *different* handful fails
    // every run. That reads as "flaky tests" and blocks `pre-push`, but nothing
    // is actually broken; the budget is just too tight to absorb scheduling
    // noise. Observed: a suite failing at 5496ms against the 5000ms default.
    //
    // A genuinely hung test still fails — just later. This buys headroom, it
    // does not mask a hang.
    hookTimeout: 30_000,
    include: ["src/**/*.render.test.tsx"],
    setupFiles: ["./vitest.render.setup.ts"],
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      // static assets (png/jpg/svg/...) cannot be parsed as modules by rolldown;
      // map every asset extension to an opaque stub. MUST be first so it wins
      // before the broad source aliases.
      {
        find: /^.*\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/,
        replacement: stub("assetStub.ts"),
      },
      // phosphor-react-native (root or any deep path) -> single icon stub
      {
        find: /^phosphor-react-native(\/.*)?$/,
        replacement: stub("phosphorReactNativeStub.tsx"),
      },
      // react-native-svg ships ESM the rolldown/oxc transform rejects -> passthrough stub.
      {
        find: /^react-native-svg(\/.*)?$/,
        replacement: stub("reactNativeSvgStub.tsx"),
      },
      // posthog-react-native ships a value-position `typeof` type alias the
      // rolldown/oxc transform rejects ("Unexpected token 'typeof'"); stub it.
      // usePostHog()->undefined exercises the production "no key" branch.
      {
        find: "posthog-react-native",
        replacement: stub("posthogReactNativeStub.tsx"),
      },
      // posthog-js is the web analytics SDK (D3); stub for render mounts that
      // pull createPostHogClient.web via AppProviders / default re-export.
      { find: "posthog-js", replacement: stub("posthogJsStub.ts") },
      // Analytics bus (D2 stage 1) imports expo-constants for app_version; the
      // real package pulls expo-modules-core EventEmitter which needs ExpoGlobal.
      { find: "expo-constants", replacement: stub("expoConstantsStub.ts") },
      // expo-application feeds $app_version on native; same ExpoGlobal trap.
      { find: "expo-application", replacement: stub("expoApplicationStub.ts") },
      // payoutMethodModel mints ids with expo-crypto (Hermes has no `crypto`
      // global); same ExpoGlobal trap.
      { find: "expo-crypto", replacement: stub("expoCryptoStub.ts") },
      // Bottom nav fires a selection haptic on tab press; expo-haptics also
      // rides expo-modules-core, so it gets the same treatment.
      { find: "expo-haptics", replacement: stub("expoHapticsStub.ts") },
      // ThemeProvider renders expo-status-bar's StatusBar. Since 58.0.4 the real
      // package loads the "expo" entry, whose Expo.fx reads __DEV__ while the
      // render setup is still importing ThemeProvider, before it defines __DEV__.
      { find: "expo-status-bar", replacement: stub("expoStatusBarStub.ts") },
      // EAS Observe wraps the root layout and marks TTI on the cold-start entry
      // routes (/login, /register, /wallet) plus the home screen; the real package
      // is a native module — same ExpoGlobal trap. Metrics only flow from device
      // builds, so the harness needs the API surface, not the behavior.
      { find: "expo-observe", replacement: stub("expoObserveStub.ts") },
      {
        find: "expo-document-picker",
        replacement: stub("expoDocumentPickerStub.ts"),
      },
      {
        find: "@xmartlabs/react-native-line",
        replacement: stub("reactNativeLineStub.ts"),
      },
      // Dual-SDK platform files (firebase phone recaptcha precedent): force web
      // roots in the happy-dom harness so posthog-react-native stays out of the
      // default AppProviders graph. Native-client tests import `.native` explicitly.
      {
        find: "@mobile/analytics/createPostHogClient",
        replacement: path.resolve(
          __dirname,
          "./src/analytics/createPostHogClient.web.ts",
        ),
      },
      {
        find: "@mobile/analytics/PostHogRoot",
        replacement: path.resolve(
          __dirname,
          "./src/analytics/PostHogRoot.web.tsx",
        ),
      },
      {
        find: "@mobile/analytics/SessionReplayGate",
        replacement: path.resolve(
          __dirname,
          "./src/analytics/SessionReplayGate.web.tsx",
        ),
      },
      {
        find: "@mobile/push/pushRegistration",
        replacement: path.resolve(
          __dirname,
          "./src/push/pushRegistration.web.ts",
        ),
      },
      // @sentry/react-native statically imports the real Flow-typed react-native.
      // As an externalized dep it is resolved by Node, NOT Vite, so the
      // react-native -> react-native-web alias below never applies to it; the real
      // RN then loads react-native/Libraries/Promise.js whose extensionless
      // `import 'promise/setimmediate/es6-extensions'` the externalized resolver
      // rejects. Stub the package so @mobile/observability/client (init/setUser
      // no-op here) stays real while the un-aliased RN path is severed.
      {
        find: "@sentry/react-native",
        replacement: stub("sentryReactNativeStub.ts"),
      },
      // expo-router's native router resolves to a non-component object under
      // happy-dom and breaks rendering; swap it for a passthrough test stub.
      // Before the package alias: a string alias also captures subpaths.
      {
        find: "expo-router/react-navigation",
        replacement: stub("expoRouterReactNavigationStub.ts"),
      },
      { find: "expo-router", replacement: stub("expoRouterStub.tsx") },
      // CustomerDesktopFooterSlot -> CustomerDesktopFooter, whose line-16 type
      // alias uses a value-position `typeof` the rolldown/oxc transform rejects
      // ("Unexpected token 'typeof'", though tsc accepts it). The desktop footer
      // is presentational chrome irrelevant to render smoke tests, so stub it.
      // Exact path (must precede the broad "@mobile" alias).
      {
        find: "@mobile/components/CustomerDesktopFooterSlot",
        replacement: stub("desktopFooterSlotStub.tsx"),
      },
      // useCopy() calls useIntl(), which needs the IntlProvider that LocaleProvider mounts in the app
      // tree; screen render tests don't mount providers, so stub it to a passthrough. (translateCopy
      // is unit-tested in the source suite.) Must precede the broad "@mobile" alias.
      {
        find: "@mobile/i18n/useCopy",
        replacement: stub("useCopyStub.ts"),
      },
      // react-native-safe-area-context ships a value-position `typeof` type alias
      // the transform rejects; imported by AccountPageShell (-> the 14 shell
      // screens) + others. Stub passes children through, hooks return zero insets.
      // Must precede "react-native" (prefix) and the broad "@mobile" alias.
      {
        find: "react-native-safe-area-context",
        replacement: stub("safeAreaContextStub.tsx"),
      },
      // @shopify/flash-list ships types the render harness cannot parse; directory
      // grids are source-tested separately. Stub to a passthrough list for mounts.
      { find: "@shopify/flash-list", replacement: stub("flashListStub.tsx") },
      { find: "expo-image", replacement: stub("expoImageStub.tsx") },
      // Native phone OTP pulls expo-firebase-recaptcha -> expo-firebase-core, which
      // expects ExpoGlobal.EventEmitter. Render tests run on web — force the web hook.
      {
        find: "@mobile/auth/useFirebasePhoneRecaptcha",
        replacement: path.resolve(
          __dirname,
          "./src/auth/useFirebasePhoneRecaptcha.web.ts",
        ),
      },
      // react-native is Flow-typed; render against react-native-web instead.
      // Use the bare package name so node/vite resolution finds react-native-web
      // wherever it is installed. In this monorepo it is HOISTED to the workspace
      // root node_modules (not apps/app/node_modules), so a hardcoded per-app
      // ./node_modules/react-native-web path would not exist.
      // Reanimated is externalized here, so both its real entry and its official
      // mock import an un-aliased "react-native" Node cannot resolve — the
      // flash-list failure class. Local stub with the mock's own semantics.
      {
        find: "react-native-reanimated",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/reanimatedStub.ts",
        ),
      },
      // Worklets twin of the reanimated stub: scheduleOnRN just calls the function.
      {
        find: "react-native-worklets",
        replacement: path.resolve(__dirname, "./src/test-support/workletsStub.ts"),
      },
      { find: "react-native", replacement: "react-native-web" },
      { find: "@mobile", replacement: path.resolve(__dirname, "./src") },
    ],
  },
});
