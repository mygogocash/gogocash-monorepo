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
// CI runs three coverage shards side by side (see .depot/workflows/ci.yml). A shard
// sees only a third of the suite, so it skips the thresholds, but only when BOTH
// the env flag and a --shard argument are present. A merge run, a plain run or a
// stray env var can never skip them.
const coverageShard =
  process.env.VITEST_COVERAGE_SHARD === "1" &&
  process.argv.some((a) => a === "--shard" || a.startsWith("--shard="));

export default defineConfig({
  root: __dirname,
  test: {
    // Extend each project config with a distinct name — Vitest requires unique
    // project names, and both configs otherwise inherit the package name.
    projects: [
      { extends: "./vitest.config.ts", test: { name: "unit" } },
      { extends: "./vitest.render.config.ts", test: { name: "render" } },
    ],
    // Projects share one coverage.reportsDirectory. Running them concurrently
    // races on coverage/.tmp (ENOENT / "Something removed the coverage
    // directory") and flakes the pre-push gate.
    fileParallelism: false,
    sequence: { concurrent: false },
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
        // Compiles to SwiftUI and runs in the WidgetKit extension process, so
        // it is not executable under vitest in either environment — counting
        // it would just book permanent uncovered lines. Its contract is
        // enforced by source-scan assertions in
        // src/__tests__/clickout-live-activity-widget-contract.test.ts.
        "src/liveactivity/*.widget.tsx",
        // Static entry point for the widget; importing it pulls expo-widgets
        // and @expo/ui into the Node graph, where they cannot load. The bridge
        // that consumes it IS covered, via an injected fake factory.
        "src/liveactivity/clickoutLiveActivityNative.ts",
      ],
      // Ratchet floors ~3 pts below the measured MERGED baseline
      // (stmts 73.8 / branch 65.8 / funcs 70.2 / lines 74.3, unit + render).
      // Raise these as coverage improves; never lower without discussion.
      ...(coverageShard
        ? {}
        : {
            thresholds: {
              statements: 70,
              branches: 62,
              functions: 66,
              lines: 71,
            },
          }),
    },
  },
});
