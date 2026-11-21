#!/usr/bin/env node
/**
 * mongo-specs: the plan, the shard reports and the summary of
 * .depot/workflows/mongo-specs.yml, which runs the apps/api real-MongoDB
 * specs on Depot runners in shards (#6768 item 1, step a).
 *
 *   node scripts/ci/mongo-specs.mjs plan --mode affected|full --shards <n> [--base <ref>]
 *   node scripts/ci/mongo-specs.mjs shard-report --reports <dir> --shard <i> --total <n>
 *     --files "<spec> ..." --outcome <step outcome> --started-at <epoch s> --out <file>
 *   node scripts/ci/mongo-specs.mjs summary --dir <dir> --shards <n> --started-at <epoch s>
 *     --plan-result <result> [--out <file>]
 *
 * Node built-ins and the runner's own spec finder only, so the plan and summary
 * jobs run with no install. Paths are relative to apps/api, as the runner
 * takes them.
 *
 * WHICH SPECS.
 *   full      what `npm run test:mongo -w gogocash-api` takes with no paths
 *             (findMongoSpecs in scripts/mongo-test-replset.mjs): the
 *             `*.mongo.spec.ts` and `*.mongo.integration.spec.ts` files under
 *             src and the `*.e2e-spec.ts` files under test that read
 *             MONGO_TEST_URI, QA_LOCAL_MONGO_URI or MONGO_URI.
 *   affected  of those, the ones the checkout can change. The changed files
 *             are the ones that differ between the working tree and its merge
 *             base with the base ref (origin/main), plus untracked files: on
 *             a dispatch the checkout is the branch head, and in a
 *             `depot ci run` it is the merge base with the local patch
 *             applied. Under apps/api, a changed file selects
 *               - every spec in the same module folder (moduleFolderOf);
 *               - every spec that imports it, directly or through other files
 *                 (relative and `src/` imports, `require`, `jest.mock`;
 *                 `import type` and `export type` are erased and do not count);
 *               - every spec that reaches the recordings folder it is in
 *                 (`src/test-support/recorded/<name>`): a file that names the
 *                 folder depends on every file in it.
 *             A change outside apps/api selects nothing, even the runner, the
 *             lockfile or the jest config: dispatch `full` for those.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { findMongoSpecs } from "../mongo-test-replset.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const API_PREFIX = "apps/api/";
const MODES = ["affected", "full"];
/** Each shard is a `depot-ubuntu-24.04-8` job; more than this is a typo, not a plan. */
const MAX_SHARDS = 8;
/**
 * A spec path the shard step may split on spaces and hand to the runner: the
 * runner checks each one again (it must be a spec file of apps/api).
 */
const SAFE_SPEC_PATH = /^(src|test)\/[A-Za-z0-9._/-]+\.(spec|e2e-spec)\.ts$/;
const CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
const RESOLVE_SUFFIXES = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", "/index.ts", "/index.js"];
const RECORDED_ROOT = "src/test-support/recorded/";
/** A recordings folder named in source: `test-support/recorded/<name>`. */
const NAMES_RECORDING = /test-support\/recorded\/([A-Za-z0-9._-]+)/g;
/**
 * Runtime imports: `import ... from`, `export ... from`, side-effect imports,
 * `import()`, `require()` and the jest module calls. A statement that starts
 * `import type` or `export type` is erased by swc and has no runtime edge.
 */
const FROM_IMPORT = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s*["']([^"'\n]+)["']/g;
const BARE_IMPORT = /(?:^|[\n;])\s*import\s*["']([^"'\n]+)["']/g;
const CALL_IMPORT =
  /\b(?:import|require|jest\.(?:mock|doMock|unmock|requireActual|requireMock))\s*\(\s*["']([^"'\n]+)["']/g;

const toPosix = (file) => file.split(path.sep).join("/");

/** The specs a run with no paths takes, in the runner's order: src, then test. */
export function fullSpecs(apiDir) {
  const { unit, e2e } = findMongoSpecs(apiDir);
  return [...unit, ...e2e].map(toPosix);
}

/**
 * The module folder of a path relative to apps/api: the nearest folder above
 * it, below src, that holds a `*.module.ts` file; with none, its first folder
 * under src (`src` for a file directly in src). Everything under test is one
 * folder, `test`. A nested folder with its own module file is a module of its
 * own. Null outside src and test.
 */
export function moduleFolderOf(apiPath, hasModuleFile) {
  if (apiPath.startsWith("test/")) return "test";
  if (!apiPath.startsWith("src/")) return null;
  const parts = apiPath.split("/");
  for (let end = parts.length - 1; end >= 2; end -= 1) {
    const folder = parts.slice(0, end).join("/");
    if (hasModuleFile(folder)) return folder;
  }
  return parts.length > 2 ? `src/${parts[1]}` : "src";
}

/** A cached "does this folder (relative to apps/api) hold a *.module.ts file?". */
export function moduleFileLookup(apiDir) {
  const cache = new Map();
  return (folder) => {
    if (!cache.has(folder)) {
      let found = false;
      try {
        found = readdirSync(path.join(apiDir, folder)).some((name) => name.endsWith(".module.ts"));
      } catch {
        found = false;
      }
      cache.set(folder, found);
    }
    return cache.get(folder);
  };
}

/** The runtime import specifiers in one source file, in order, without repeats. */
export function importSpecifiers(source) {
  const found = [];
  const add = (specifier) => {
    if (!found.includes(specifier)) found.push(specifier);
  };
  for (const match of source.matchAll(FROM_IMPORT)) {
    if (match[2]) continue; // import type / export type
    add(match[4]);
  }
  for (const match of source.matchAll(BARE_IMPORT)) add(match[1]);
  for (const match of source.matchAll(CALL_IMPORT)) add(match[1]);
  return found;
}

/** The recordings folder names one source file mentions, without repeats. */
export function recordingNames(source) {
  return [...new Set([...source.matchAll(NAMES_RECORDING)].map((match) => match[1]))];
}

/** Every file under a folder of apps/api, as paths relative to apps/api; node_modules left out. */
function listFiles(apiDir, folder) {
  const out = [];
  const visit = (relative) => {
    let entries;
    try {
      entries = readdirSync(path.join(apiDir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") visit(child);
      } else if (entry.isFile()) {
        out.push(child);
      }
    }
  };
  visit(folder);
  return out.sort();
}

/**
 * Resolves an import specifier of `fromFile` to a file of apps/api, or null
 * (a package, or nothing there). `src/...` is the jest moduleNameMapper of
 * both set-ups (apps/api/src).
 */
export function resolveImport(specifier, fromFile, fileExists) {
  let base;
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  } else if (specifier.startsWith("src/")) {
    base = specifier;
  } else {
    return null;
  }
  if (base.startsWith("../") || base === "..") return null;
  if (fileExists(base)) return base;
  for (const suffix of RESOLVE_SUFFIXES) {
    if (fileExists(base + suffix)) return base + suffix;
  }
  return null;
}

/**
 * The dependency graph of apps/api's src and test folders, reversed: for
 * each file, the files that depend on it. A file depends on what it imports
 * at runtime, and on every file in each recordings folder it names.
 */
export function dependentsGraph(apiDir) {
  const files = [...listFiles(apiDir, "src"), ...listFiles(apiDir, "test")];
  const known = new Set(files);
  const fileExists = (relative) => known.has(relative);
  const recordingFiles = new Map();
  for (const file of files) {
    if (!file.startsWith(RECORDED_ROOT)) continue;
    const name = file.slice(RECORDED_ROOT.length).split("/")[0];
    if (!recordingFiles.has(name)) recordingFiles.set(name, []);
    recordingFiles.get(name).push(file);
  }
  const dependents = new Map();
  const addEdge = (from, to) => {
    if (!dependents.has(to)) dependents.set(to, new Set());
    dependents.get(to).add(from);
  };
  for (const file of files) {
    if (!CODE_FILE.test(file)) continue;
    const source = readFileSync(path.join(apiDir, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      const target = resolveImport(specifier, file, fileExists);
      if (target && target !== file) addEdge(file, target);
    }
    for (const name of recordingNames(source)) {
      for (const recording of recordingFiles.get(name) ?? []) addEdge(file, recording);
    }
  }
  return dependents;
}

/**
 * The specs that `changed` (paths relative to apps/api) selects, with why, in
 * the order of `specs`. `dependents` is dependentsGraph's map.
 */
export function selectAffected({ specs, changed, dependents, hasModuleFile }) {
  const reasons = new Map();
  const note = (spec, reason) => {
    if (!reasons.has(spec)) reasons.set(spec, []);
    const list = reasons.get(spec);
    if (!list.includes(reason) && list.length < 3) list.push(reason);
  };
  const specSet = new Set(specs);
  const changedModules = new Map();
  for (const file of changed) {
    const folder = moduleFolderOf(file, hasModuleFile);
    if (folder && !changedModules.has(folder)) changedModules.set(folder, file);
  }
  for (const spec of specs) {
    const folder = moduleFolderOf(spec, hasModuleFile);
    if (folder && changedModules.has(folder)) {
      note(spec, `module folder ${folder} (${changedModules.get(folder)})`);
    }
  }
  for (const file of changed) {
    if (specSet.has(file)) note(file, "the spec itself changed");
    // Breadth-first over the files that depend on `file`.
    const seen = new Set([file]);
    let frontier = [file];
    while (frontier.length > 0) {
      const next = [];
      for (const current of frontier) {
        for (const dependent of dependents.get(current) ?? []) {
          if (seen.has(dependent)) continue;
          seen.add(dependent);
          next.push(dependent);
          if (specSet.has(dependent)) note(dependent, `depends on ${file}`);
        }
      }
      frontier = next;
    }
  }
  return specs.filter((spec) => reasons.has(spec)).map((spec) => ({ spec, reasons: reasons.get(spec) }));
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * The files the checkout changes against `base`, as repo-relative paths: the
 * tracked files whose working-tree content differs from the merge base
 * (renames as a deletion and an addition), and the untracked files that
 * .gitignore does not hide. Returns the merge base too.
 */
export function changedFiles(repoRoot, base) {
  const mergeBase = git(["merge-base", base, "HEAD"], repoRoot).trim();
  const tracked = git(["diff", "--no-renames", "--name-only", mergeBase], repoRoot);
  const untracked = git(["ls-files", "--others", "--exclude-standard"], repoRoot);
  const files = new Set(
    `${tracked}\n${untracked}`
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return { mergeBase, files: [...files].sort() };
}

/**
 * The shard weight of a spec: its own bytes, plus the bytes of every
 * recordings folder it or a file it imports names (a recorded spec's time
 * goes on the steps it replays, which live there). No timing table exists.
 */
function specWeights(apiDir, specs) {
  const sizeOf = (relative) => {
    try {
      return statSync(path.join(apiDir, relative)).size;
    } catch {
      return 0;
    }
  };
  const folderBytes = new Map();
  const recordingsBytes = (name) => {
    if (!folderBytes.has(name)) {
      const files = listFiles(apiDir, `${RECORDED_ROOT}${name}`);
      folderBytes.set(name, files.reduce((sum, file) => sum + sizeOf(file), 0));
    }
    return folderBytes.get(name);
  };
  const known = (relative) => existsSync(path.join(apiDir, relative)) && statSync(path.join(apiDir, relative)).isFile();
  const weights = new Map();
  for (const spec of specs) {
    const source = readFileSync(path.join(apiDir, spec), "utf8");
    const names = new Set(recordingNames(source));
    for (const specifier of importSpecifiers(source)) {
      const target = resolveImport(specifier, spec, known);
      if (target && CODE_FILE.test(target)) {
        for (const name of recordingNames(readFileSync(path.join(apiDir, target), "utf8"))) names.add(name);
      }
    }
    let weight = sizeOf(spec);
    for (const name of names) weight += recordingsBytes(name);
    weights.set(spec, weight);
  }
  return weights;
}

/**
 * Splits specs into at most `total` shards (never more shards than specs):
 * heaviest first, each onto the lightest shard so far, the lower index on a
 * tie. Each shard's files are sorted. The same input gives the same shards.
 */
export function shardSpecs(specs, total, weightOf) {
  const count = Math.max(1, Math.min(total, specs.length));
  const shards = Array.from({ length: count }, (_, i) => ({ shard: i + 1, weight: 0, files: [] }));
  const ordered = [...specs].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b));
  for (const spec of ordered) {
    let lightest = shards[0];
    for (const shard of shards) if (shard.weight < lightest.weight) lightest = shard;
    lightest.files.push(spec);
    lightest.weight += weightOf(spec);
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}

/** The `mode` and `shards` inputs, checked. Throws ("refused: ...") on anything else. */
export function parsePlanInputs({ mode, shards }) {
  const cleanMode = String(mode ?? "").trim();
  if (!MODES.includes(cleanMode)) {
    throw new Error(`refused: mode "${cleanMode}": give affected or full`);
  }
  const text = String(shards ?? "").trim();
  const count = Number(text);
  if (!/^\d+$/.test(text) || count < 1 || count > MAX_SHARDS) {
    throw new Error(`refused: shards "${text}": give a whole number from 1 to ${MAX_SHARDS}`);
  }
  return { mode: cleanMode, shards: count };
}

/**
 * The plan: the selected specs and the shard matrix. `changed` is
 * changedFiles' result (affected mode only).
 */
export function buildPlan({ apiDir, mode, shards, changed }) {
  const specs = fullSpecs(apiDir);
  const unsafe = specs.filter((spec) => !SAFE_SPEC_PATH.test(spec));
  if (unsafe.length > 0) {
    throw new Error(`refused: spec path(s) the shard step cannot pass safely: ${unsafe.join(", ")}`);
  }
  let selected;
  let apiChanged = [];
  if (mode === "full") {
    selected = specs.map((spec) => ({ spec, reasons: ["full"] }));
  } else {
    apiChanged = changed.files
      .filter((file) => file.startsWith(API_PREFIX))
      .map((file) => file.slice(API_PREFIX.length));
    selected = selectAffected({
      specs,
      changed: apiChanged,
      dependents: dependentsGraph(apiDir),
      hasModuleFile: moduleFileLookup(apiDir),
    });
  }
  const files = selected.map(({ spec }) => spec);
  const weights = files.length > 0 ? specWeights(apiDir, files) : new Map();
  const planned = files.length > 0 ? shardSpecs(files, shards, (spec) => weights.get(spec) ?? 0) : [];
  // With nothing selected the shard job is skipped (count 0); its matrix still
  // gets one leg, because an empty include list is not a valid matrix.
  const matrix = {
    include:
      planned.length > 0
        ? planned.map((shard) => ({
            shard: shard.shard,
            total: planned.length,
            count: shard.files.length,
            files: shard.files.join(" "),
          }))
        : [{ shard: 0, total: 0, count: 0, files: "" }],
  };
  return { mode, specsInRepo: specs.length, apiChanged, selected, shards: planned, matrix };
}

/** The plan's job summary: what was selected and why, and each shard's size. */
function planSummary(plan, { base, mergeBase, changedCount, event, ref }) {
  const lines = ["## Real-MongoDB specs: plan", ""];
  lines.push(`- Mode: \`${plan.mode}\` (event \`${event || "none"}\`, ref \`${ref || "none"}\`)`);
  if (plan.mode === "affected") {
    lines.push(`- Changed against \`${base}\` (merge base \`${mergeBase}\`): ${changedCount} file(s), ${plan.apiChanged.length} under apps/api`);
  }
  lines.push(`- Selected: ${plan.selected.length} of ${plan.specsInRepo} real-MongoDB spec files`);
  lines.push(`- Shards: ${plan.shards.length}`);
  lines.push("");
  if (plan.shards.length > 0) {
    lines.push("| Shard | Files | Weight (bytes) |", "| --- | --- | --- |");
    for (const shard of plan.shards) lines.push(`| ${shard.shard} | ${shard.files.length} | ${shard.weight} |`);
    lines.push("");
  }
  if (plan.mode === "affected") {
    if (plan.selected.length === 0) {
      lines.push("No real-MongoDB spec depends on a changed file under apps/api. Dispatch `full` to run them all.");
    } else {
      lines.push("<details><summary>Why each spec was selected</summary>", "", "```");
      for (const { spec, reasons } of plan.selected) lines.push(`${spec}: ${reasons.join("; ")}`);
      lines.push("```", "", "</details>");
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/** One jest report's spec files: each suite, then its passed, failed and skipped tests, then its time. */
export function suitesFromJestReport(report, apiDir) {
  if (!Array.isArray(report?.testResults)) throw new Error("it has no testResults list");
  // jest names files by their real paths; apps/api may be reached through a
  // link (macOS /var is /private/var), so both spellings of each are tried.
  const roots = [path.resolve(apiDir)];
  try {
    roots.push(realpathSync(apiDir));
  } catch {
    // apps/api is not there to resolve: the given spelling is all there is.
  }
  const relative = (file) => {
    const spellings = [path.resolve(file)];
    try {
      spellings.push(realpathSync(file));
    } catch {
      // A file that is gone keeps the name jest gave it.
    }
    for (const spelling of spellings) {
      for (const root of roots) {
        if (spelling.startsWith(`${root}${path.sep}`)) return toPosix(path.relative(root, spelling));
      }
    }
    return toPosix(path.resolve(file));
  };
  return report.testResults.map((file) => {
    const tests = Array.isArray(file?.assertionResults) ? file.assertionResults : [];
    const passed = tests.filter((test) => test?.status === "passed").length;
    const failed = tests.filter((test) => test?.status === "failed").length;
    const skipped = tests.length - passed - failed;
    // jest's --json report gives each file startTime and endTime (copied from
    // its internal perfStats, which the report leaves out); perfStats is read
    // only as a fallback.
    const start = Number(file?.startTime ?? file?.perfStats?.start);
    const end = Number(file?.endTime ?? file?.perfStats?.end);
    const durationMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
    const status = file?.status === "failed" || failed > 0 ? "failed" : passed > 0 ? "passed" : "skipped";
    return { suite: relative(String(file?.name)), passed, failed, skipped, durationMs, status };
  });
}

const REPORT_NAMES = ["jest-report.json", "jest-e2e-report.json"];

/**
 * A shard's report, from the jest reports the runner copied into
 * `reportsDir` (MONGO_TEST_REPORT_DIR). A requested spec no report lists is
 * `missing`; a report that cannot be read is a problem, not an empty shard.
 */
export function shardReport({ reportsDir, apiDir, shard, total, files, outcome, startedAt, finishedAt }) {
  const suites = [];
  const problems = [];
  for (const name of REPORT_NAMES) {
    const file = path.join(reportsDir, name);
    if (!existsSync(file)) continue;
    try {
      suites.push(...suitesFromJestReport(JSON.parse(readFileSync(file, "utf8")), apiDir));
    } catch (error) {
      problems.push(`${name} could not be read: ${error?.message ?? error}`);
    }
  }
  suites.sort((a, b) => a.suite.localeCompare(b.suite));
  const listed = new Set(suites.map((suite) => suite.suite));
  const missing = files.filter((spec) => !listed.has(spec));
  const seconds = Math.max(0, Math.round(finishedAt - startedAt));
  return {
    shard,
    total,
    outcome,
    startedAt: new Date(startedAt * 1000).toISOString(),
    finishedAt: new Date(finishedAt * 1000).toISOString(),
    seconds,
    requested: files.length,
    suites,
    missing,
    problems,
  };
}

const sum = (list, key) => list.reduce((total, item) => total + item[key], 0);

/** A shard's short job summary. */
function shardSummary(report) {
  const failed = report.suites.filter((suite) => suite.status !== "passed");
  const lines = [
    `## Real-MongoDB specs: shard ${report.shard} of ${report.total}`,
    "",
    `- Test step: ${report.outcome}; ${report.seconds} s in this job`,
    `- Suites: ${report.suites.length} of ${report.requested} requested; tests ${sum(report.suites, "passed")} passed, ${sum(report.suites, "failed")} failed, ${sum(report.suites, "skipped")} skipped`,
  ];
  if (failed.length + report.missing.length + report.problems.length > 0) {
    lines.push("", "```");
    for (const suite of failed) lines.push(`${suite.status.toUpperCase()} ${suite.suite}`);
    for (const spec of report.missing) lines.push(`MISSING ${spec} (no jest report lists it)`);
    for (const problem of report.problems) lines.push(`PROBLEM ${problem}`);
    lines.push("```");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The shards joined. `ok` is false when the plan failed, a shard's report is
 * missing, a test step did not succeed, a suite failed or ran no test, a
 * requested spec is missing from the reports, or a report could not be read.
 */
export function joinShards({ reports, expectedShards, planResult, startedAt, finishedAt }) {
  const problems = [];
  if (planResult !== "success") problems.push(`the plan job ended ${planResult || "without a result"}`);
  const byShard = new Map(reports.map((report) => [report.shard, report]));
  for (let shard = 1; shard <= expectedShards; shard += 1) {
    if (!byShard.has(shard)) problems.push(`shard ${shard} wrote no report`);
  }
  const suites = reports.flatMap((report) => report.suites.map((suite) => ({ ...suite, shard: report.shard })));
  const failedSuites = suites.filter((suite) => suite.status !== "passed").map((suite) => suite.suite).sort();
  const missing = reports.flatMap((report) => report.missing).sort();
  for (const report of reports) {
    if (report.outcome !== "success") problems.push(`shard ${report.shard}: the test step ended ${report.outcome}`);
    for (const problem of report.problems) problems.push(`shard ${report.shard}: ${problem}`);
  }
  const ordered = [...reports].sort((a, b) => a.shard - b.shard);
  const slowest = ordered.reduce((max, report) => (max === null || report.seconds > max.seconds ? report : max), null);
  const shardSeconds = sum(reports, "seconds");
  return {
    ok: problems.length === 0 && failedSuites.length === 0 && missing.length === 0,
    // A failed plan gives no start time (0): no wall time to report.
    wallSeconds: startedAt > 0 ? Math.max(0, Math.round(finishedAt - startedAt)) : 0,
    shardSeconds,
    shards: ordered.map((report) => ({ shard: report.shard, seconds: report.seconds, suites: report.suites.length, outcome: report.outcome })),
    slowest: slowest ? { shard: slowest.shard, seconds: slowest.seconds, suites: slowest.suites.length } : null,
    tests: { passed: sum(suites, "passed"), failed: sum(suites, "failed"), skipped: sum(suites, "skipped") },
    suiteCount: suites.length,
    failedSuites,
    missing,
    problems,
    suites: suites.sort((a, b) => a.suite.localeCompare(b.suite)),
  };
}

const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`;

/** The summary job's report. */
function joinedSummary(joined, { selected }) {
  const lines = ["## Real-MongoDB specs: summary", ""];
  if (selected === 0 && joined.problems.length === 0) {
    lines.push("No spec was selected, so no shard ran.");
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    `- Result: ${joined.ok ? "every selected suite passed" : "FAILED"}`,
    `- Total wall time: ${minutes(joined.wallSeconds)} (${joined.wallSeconds} s, from the plan job's first step to this one)`,
    `- Shard minutes (runner minutes, measured inside each shard job): ${minutes(joined.shardSeconds)} (${joined.shardSeconds} s) on depot-ubuntu-24.04-8`,
    `- Slowest shard: ${joined.slowest ? `${joined.slowest.shard}, ${joined.slowest.seconds} s, ${joined.slowest.suites} suites` : "none"}`,
    `- Suites: ${joined.suiteCount}; tests ${joined.tests.passed} passed, ${joined.tests.failed} failed, ${joined.tests.skipped} skipped`,
    "",
    "| Shard | Suites | Seconds | Test step |",
    "| --- | --- | --- | --- |",
    ...joined.shards.map((shard) => `| ${shard.shard} | ${shard.suites} | ${shard.seconds} | ${shard.outcome} |`),
    "",
  );
  if (joined.failedSuites.length + joined.missing.length + joined.problems.length > 0) {
    lines.push("```");
    for (const suite of joined.failedSuites) lines.push(`FAILED ${suite}`);
    for (const spec of joined.missing) lines.push(`MISSING ${spec}`);
    for (const problem of joined.problems) lines.push(`PROBLEM ${problem}`);
    lines.push("```", "");
  }
  return `${lines.join("\n")}\n`;
}

/** `--name value` pairs, each name at most once. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    if (!name?.startsWith("--") || i + 1 >= argv.length) throw new Error(`refused: expected --name value pairs, got "${name ?? ""}"`);
    const key = name.slice(2);
    if (key in out) throw new Error(`refused: --${key} given twice`);
    out[key] = argv[i + 1];
  }
  return out;
}

function appendOutput(file, values) {
  if (!file) return;
  appendFileSync(file, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""));
}

function appendSummary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

function wholeNumber(value, name) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) throw new Error(`refused: --${name} "${text}" is not a whole number`);
  return Number(text);
}

export function main(argv, { repoRoot = REPO_ROOT, now = () => Date.now() / 1000 } = {}) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const apiDir = path.join(repoRoot, "apps", "api");
  if (command === "plan") {
    const { mode, shards } = parsePlanInputs({ mode: args.mode, shards: args.shards });
    const base = args.base ?? "origin/main";
    const changed = mode === "affected" ? changedFiles(repoRoot, base) : { mergeBase: "", files: [] };
    const plan = buildPlan({ apiDir, mode, shards, changed });
    console.log(
      `[mongo-specs] mode ${mode} (event ${process.env.GITHUB_EVENT_NAME || "none"}, ref ${process.env.GITHUB_REF || "none"}): ` +
        `${plan.selected.length} of ${plan.specsInRepo} spec files in ${plan.shards.length} shard(s)` +
        (mode === "affected" ? `; ${plan.apiChanged.length} changed file(s) under apps/api against ${base} (merge base ${changed.mergeBase})` : ""),
    );
    for (const { spec, reasons } of plan.selected) console.log(`[mongo-specs] ${spec}: ${reasons.join("; ")}`);
    appendOutput(process.env.GITHUB_OUTPUT, {
      matrix: JSON.stringify(plan.matrix),
      count: plan.selected.length,
      shards: plan.shards.length,
    });
    appendSummary(planSummary(plan, {
      base,
      mergeBase: changed.mergeBase,
      changedCount: changed.files.length,
      event: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
    }));
    return 0;
  }
  if (command === "shard-report") {
    const report = shardReport({
      reportsDir: args.reports,
      apiDir,
      shard: wholeNumber(args.shard, "shard"),
      total: wholeNumber(args.total, "total"),
      files: String(args.files ?? "").split(" ").filter(Boolean),
      outcome: String(args.outcome ?? ""),
      startedAt: wholeNumber(args["started-at"], "started-at"),
      finishedAt: now(),
    });
    writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
    appendSummary(shardSummary(report));
    console.log(`[mongo-specs] shard ${report.shard}: ${report.suites.length} suites, ${report.missing.length} missing, test step ${report.outcome}`);
    return 0;
  }
  if (command === "summary") {
    // A failed plan leaves its outputs empty: no shard is expected, and the
    // plan's result fails the summary.
    const expectedShards = wholeNumber(args.shards || "0", "shards");
    const reports = existsSync(args.dir)
      ? readdirSync(args.dir)
          .filter((name) => /^mongo-specs-shard-\d+\.json$/.test(name))
          .map((name) => JSON.parse(readFileSync(path.join(args.dir, name), "utf8")))
      : [];
    const joined = joinShards({
      reports,
      expectedShards,
      planResult: String(args["plan-result"] ?? ""),
      startedAt: wholeNumber(args["started-at"] || "0", "started-at"),
      finishedAt: now(),
    });
    if (args.out) writeFileSync(args.out, `${JSON.stringify(joined, null, 2)}\n`);
    const text = joinedSummary(joined, { selected: expectedShards === 0 ? 0 : joined.suiteCount + joined.missing.length });
    appendSummary(text);
    process.stdout.write(text);
    return joined.ok ? 0 : 1;
  }
  throw new Error(`refused: unknown command "${command ?? ""}": give plan, shard-report or summary`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[mongo-specs] ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
