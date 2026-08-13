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
    // Vitest defaults to a 5s per-test budget. That is too tight for this suite on a
    // machine that is also running a dev server, another workspace's tests, or a
    // container build — the normal state during a monorepo push. Tests then land
    // either side of the line and a DIFFERENT handful fails each run, which reads as
    // "flaky tests" and blocks `pre-push`, the gate in front of `main`. Observed on
    // 2026-08-13: `npm run test:coverage -w gogocash-admin` failed a push with
    // "Test timed out in 5000ms" plus a quest-fixture assertion, then passed
    // 243 files / 1865 tests unchanged on the next run, and passed in Depot CI.
    //
    // A genuinely hung test still fails — just later. This buys headroom to absorb
    // scheduling noise; it does not mask a hang. Mirrors apps/app, which raised the
    // same two budgets to 30s for exactly this reason.
    hookTimeout: 30_000,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: 30_000,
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
