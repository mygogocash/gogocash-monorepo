import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: __dirname,
  test: {
    // Builds default to the new design when EXPO_PUBLIC_DESIGN_MIX is unset
    // (owner, 2026-10-23). Unit tests pin the old design; each test opts into
    // the pieces it covers. Same pin as vitest.render.config.ts.
    env: {
      EXPO_PUBLIC_DESIGN_MIX: "none",
    },
    environment: "node",
    // Most of this suite is fast source/unit work, but a few evidence-bundle
    // tests shell out and legitimately run for seconds. Vitest's 5s default
    // left no headroom: `gototrack-preflight-evidence` was observed failing at
    // 5496ms against it, and which test crosses the line depends on machine
    // load rather than on any defect. See vitest.render.config.ts for the same
    // reasoning on the render suite.
    hookTimeout: 30_000,
    include: ["src/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      // Auth-session invalidation reports handled teardown failures through the
      // real observability wrapper. Stub only its native Sentry transport here:
      // the externalized package imports an un-aliased React Native deep path
      // that Node cannot resolve, while wrapper behavior has dedicated tests.
      {
        find: "@sentry/react-native",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/sentryReactNativeStub.ts",
        ),
      },
      // react-native is Flow-typed; node tests alias to react-native-web (compiled JS).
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
      {
        find: "@xmartlabs/react-native-line",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/reactNativeLineStub.ts",
        ),
      },
      // @shopify/flash-list is externalized in the node env, so its internal
      // require("react-native") bypasses the alias above and hits the real
      // Flow-typed package ("Unexpected token 'typeof'"). Stub it like the
      // render config does — unit suites only import pure helpers around it.
      {
        find: "@shopify/flash-list",
        replacement: path.resolve(__dirname, "./src/test-support/flashListStub.tsx"),
      },
      // bus.ts imports expo-application + expo-constants for super props; keep
      // node suite free of expo-modules-core (api/client now routes through the bus).
      {
        find: "expo-application",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoApplicationStub.ts",
        ),
      },
      {
        find: "expo-constants",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoConstantsStub.ts",
        ),
      },
      // payoutMethodModel mints ids with expo-crypto (Hermes has no `crypto`
      // global); same expo-modules-core trap in the node env.
      {
        find: "expo-crypto",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoCryptoStub.ts",
        ),
      },
      // ThemeProvider imports expo-status-bar, whose 58.0.4 build loads the real
      // "expo" entry; Node cannot resolve that entry's extensionless ESM imports.
      {
        find: "expo-status-bar",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoStatusBarStub.ts",
        ),
      },
      {
        find: "expo-document-picker",
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoDocumentPickerStub.ts",
        ),
      },
      // Superconductor worktrees often symlink root node_modules to the primary
      // checkout. Point schema imports at THIS worktree so local edits are what
      // projectEventPayload allowlists during unit tests.
      {
        find: "@gogocash/analytics-schema",
        replacement: path.resolve(
          __dirname,
          "../../packages/analytics-schema/src/index.ts",
        ),
      },
      { find: "@mobile", replacement: path.resolve(__dirname, "./src") },
    ],
  },
});
