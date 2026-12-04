// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #5812 review round 1, H1: eight redesign lists read `pageSize` inside a
 * `useMemo` whose dependency list left it out, so "Show" did nothing on page 1
 * (picking a size there resets the page to the page it is already on, so the
 * memo never re-ran) and Show 50 hid rows 26 to 50.
 *
 * `react-hooks/exhaustive-deps` finds that class, but `.oxlintrc.json` cannot
 * switch the whole rule on yet: about 30 older redesign memos depend on a
 * `data ?? []` fallback, a re-render cost the rule also reports. This guard
 * runs oxlint with that one rule over every redesign source file and fails
 * only on a missing dependency, the kind that draws stale rows.
 *
 * A query key that leaves out a value its `queryFn` sends (Tracking links and
 * Tracking liveness left out `pageSize`) is outside this rule; each paged
 * list's "Show on page 1" test pins that.
 *
 * A clean run proves nothing by itself: if the flags lost the rule, or oxlint
 * renamed its code or message, the filter would find nothing anywhere. So the
 * same run must first report the one missing dependency in its fixture.
 */
const REDESIGN = resolve(process.cwd(), "src/redesign");
const FIXTURE = resolve(
  process.cwd(),
  "lint-fixtures/react-hooks/exhaustive-deps-missing.tsx",
);
const require = createRequire(import.meta.url);
const oxlintBin = resolve(
  dirname(require.resolve("oxlint/package.json")),
  "bin/oxlint",
);

function sources(dir = REDESIGN): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

type OxlintReport = {
  diagnostics: {
    code: string;
    filename: string;
    labels: { span: { line: number } }[];
    message: string;
  }[];
  number_of_files: number;
};

/** Each missing dependency oxlint reports in `files`, as `path:line message`. */
function missingDependencies(files: string[], root: string): string[] {
  // The flags replace .oxlintrc.json's rules: exactly this one rule runs.
  const result = spawnSync(
    process.execPath,
    [
      oxlintBin,
      "-A",
      "all",
      "--react-plugin",
      "-D",
      "react-hooks/exhaustive-deps",
      "--format",
      "json",
      ...files,
    ],
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );

  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout) as OxlintReport;
  // oxlint leaves some file names out without a word (a name with `.min.`
  // is taken for a bundle), so every source file must be counted.
  expect(report.number_of_files).toBe(files.length);

  return report.diagnostics
    .filter(
      (diagnostic) =>
        diagnostic.code === "react-hooks(exhaustive-deps)" &&
        /missing dependenc/.test(diagnostic.message),
    )
    .map(
      (diagnostic) =>
        `${relative(root, diagnostic.filename)}:${diagnostic.labels[0]?.span.line} ${diagnostic.message}`,
    );
}

describe("redesign hook dependencies (#5812 review, H1)", () => {
  it("reports the missing dependency in its fixture", () => {
    expect(missingDependencies([FIXTURE], dirname(FIXTURE))).toEqual([
      expect.stringMatching(/^exhaustive-deps-missing\.tsx:\d+ .*pageSize/),
    ]);
  });

  it("leaves no value out of a hook's dependency list", () => {
    expect(missingDependencies(sources(), REDESIGN)).toEqual([]);
  }, 120_000);
});
