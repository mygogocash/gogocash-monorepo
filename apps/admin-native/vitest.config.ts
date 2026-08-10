import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: __dirname,
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
  },
  resolve: {
    alias: [
      {
        find: /^@admin\/(.*)$/,
        replacement: path.resolve(__dirname, "./src/$1"),
      },
      // react-native ships Flow source vitest cannot parse; the units under
      // test only need Platform.OS. Same approach apps/app uses for Sentry.
      {
        find: /^react-native$/,
        replacement: path.resolve(
          __dirname,
          "./src/test-support/reactNativeStub.tsx",
        ),
      },
      {
        find: /^expo-crypto$/,
        replacement: path.resolve(
          __dirname,
          "./src/test-support/expoCryptoStub.ts",
        ),
      },
    ],
  },
});
