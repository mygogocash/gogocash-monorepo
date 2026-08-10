import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Coverage floors are set just under the current measured baseline rather than
 * copied from apps/app, whose numbers are calibrated to a 5.8k-module app.
 * Copying those would make this gate either trivially green or inexplicably red.
 * Ratchet upward as screens land.
 */
export default defineConfig({
  root: __dirname,
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/test-support/**"],
      thresholds: { lines: 60, functions: 60, branches: 60, statements: 60 },
    },
  },
  resolve: {
    alias: [
      {
        find: /^@admin\/(.*)$/,
        replacement: path.resolve(__dirname, "./src/$1"),
      },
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
