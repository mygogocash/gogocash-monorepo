import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    // Default env is node — keeps existing pure-module tests fast and
    // avoids breaking server-side modules. Component tests opt in to
    // happy-dom via a `// @vitest-environment happy-dom` doc-comment
    // at the top of `*.test.tsx` files. See `src/__tests__/rtl-smoke.test.tsx`.
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./vitest.setup.ts"],
    // Coverage is enforced via `npm run test:coverage` (and in CI). Thresholds
    // are ratchet floors calibrated to the measured baseline: they pass today
    // and fail the build on regression. Raise them as coverage improves.
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "text", "html", "lcov"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/**/__tests__/**",
        "src/**/*.d.ts",
      ],
      // Ratchet floors ~3 pts below the measured baseline
      // (stmts 43.9 / branch 45.3 / funcs 37.8 / lines 45.1, all of src/**).
      // Raise these as coverage improves; never lower without discussion.
      thresholds: {
        statements: 40,
        branches: 42,
        functions: 34,
        lines: 42,
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
