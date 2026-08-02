import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: __dirname,
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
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
      { find: "react-native", replacement: "react-native-web" },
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
      { find: "@mobile", replacement: path.resolve(__dirname, "./src") },
    ],
  },
});
