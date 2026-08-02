import { defineConfig } from "vitest/config";

// Merged-coverage runner. Executes BOTH the unit suite (vitest.config.ts, node
// env, source-string tests) and the render suite (vitest.render.config.ts,
// happy-dom, mounted screens) in a single pass and reports their COMBINED
// coverage. Coverage is a root-level concern in Vitest, so it lives here rather
// than in either project config — those stay untouched so `npm run test` /
// `npm run test:render` keep their exact current behavior.
//
// Used only by `npm run test:coverage`. Thresholds are calibrated to the
// measured baseline (ratchet floors) so the gate passes today and blocks
// regressions.
export default defineConfig({
  root: __dirname,
  test: {
    // Extend each project config with a distinct name — Vitest requires unique
    // project names, and both configs otherwise inherit the package name.
    projects: [
      { extends: "./vitest.config.ts", test: { name: "unit" } },
      { extends: "./vitest.render.config.ts", test: { name: "render" } },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "text", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/**/*.render.test.tsx",
        "src/**/__tests__/**",
        "src/test-support/**",
        "src/**/*.d.ts",
      ],
      // Ratchet floors ~3 pts below the measured MERGED baseline
      // (stmts 73.8 / branch 65.8 / funcs 70.2 / lines 74.3, unit + render).
      // Raise these as coverage improves; never lower without discussion.
      thresholds: {
        statements: 70,
        branches: 62,
        functions: 66,
        lines: 71,
      },
    },
  },
});
