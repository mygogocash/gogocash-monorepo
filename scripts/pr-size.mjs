#!/usr/bin/env node
/**
 * pr-size — advisory changed-LOC report for a PR range.
 *
 * Counts added+deleted lines from `git diff --numstat`, excluding lockfiles
 * and generated/vendored paths. Warns above WARN_LINES (~400) and flags above
 * FLAG_LINES (1,000). Always exits 0 on size findings — advisory only; never
 * wire into ci-gate.
 *
 * Usage:
 *   node scripts/pr-size.mjs [--base <ref>] [--head <ref>]
 *
 * Defaults: base = origin/main (or main), head = HEAD.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

export const WARN_LINES = 400;
export const FLAG_LINES = 1000;

export const EXCLUDE_REASON = Object.freeze({
  lockfile: "lockfile",
  generated: "generated",
});

const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "composer.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "bun.lockb",
  "bun.lock",
]);

/** Path segments / suffixes that mean generated or vendored noise. */
const GENERATED_PATH =
  /(^|\/)(\.next|\.turbo|dist|build|coverage|out|vendor|node_modules|Pods|DerivedData|generated)(\/|$)/i;
const GENERATED_SUFFIX =
  /\.(generated\.[^/]+|min\.js|bundle\.js|snap)$/i;

/**
 * @param {string} filePath
 * @returns {string | null} exclusion reason, or null when the path is counted
 */
export function classifyPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (LOCKFILE_BASENAMES.has(base)) return EXCLUDE_REASON.lockfile;
  if (GENERATED_PATH.test(normalized) || GENERATED_SUFFIX.test(normalized)) {
    return EXCLUDE_REASON.generated;
  }
  return null;
}

/**
 * @param {string} text
 * @returns {{ added: number, deleted: number, path: string }[]}
 */
export function parseNumstat(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const tab1 = line.indexOf("\t");
    const tab2 = line.indexOf("\t", tab1 + 1);
    if (tab1 < 0 || tab2 < 0) continue;
    const addedRaw = line.slice(0, tab1);
    const deletedRaw = line.slice(tab1 + 1, tab2);
    const path = line.slice(tab2 + 1);
    // Binary files show as `-` / `-`.
    if (addedRaw === "-" || deletedRaw === "-") continue;
    const added = Number(addedRaw);
    const deleted = Number(deletedRaw);
    if (!Number.isFinite(added) || !Number.isFinite(deleted) || !path) continue;
    rows.push({ added, deleted, path });
  }
  return rows;
}

/**
 * @param {{ added: number, deleted: number, path: string }[]} rows
 */
export function summarizeDiff(rows) {
  let countedLines = 0;
  let rawLines = 0;
  let excludedLines = 0;
  let filesCounted = 0;
  let filesExcluded = 0;
  /** @type {Record<string, number>} */
  const excludedByReason = {
    [EXCLUDE_REASON.lockfile]: 0,
    [EXCLUDE_REASON.generated]: 0,
  };

  for (const row of rows) {
    const lines = row.added + row.deleted;
    rawLines += lines;
    const reason = classifyPath(row.path);
    if (reason) {
      filesExcluded += 1;
      excludedLines += lines;
      excludedByReason[reason] += lines;
      continue;
    }
    filesCounted += 1;
    countedLines += lines;
  }

  /** @type {'ok' | 'warn' | 'flag'} */
  let level = "ok";
  if (countedLines >= FLAG_LINES) level = "flag";
  else if (countedLines >= WARN_LINES) level = "warn";

  return {
    countedLines,
    rawLines,
    excludedLines,
    filesCounted,
    filesExcluded,
    excludedByReason,
    level,
  };
}

/**
 * @param {ReturnType<typeof summarizeDiff>} summary
 */
export function formatReport(summary) {
  const headline =
    summary.level === "flag"
      ? `ADVISORY FLAG: counted ${summary.countedLines} lines (threshold ${FLAG_LINES})`
      : summary.level === "warn"
        ? `ADVISORY WARN: counted ${summary.countedLines} lines (threshold ${WARN_LINES})`
        : `ADVISORY OK: counted ${summary.countedLines} lines (warn ≥ ${WARN_LINES}, flag ≥ ${FLAG_LINES})`;

  const lines = [
    "## PR size (advisory — not a merge gate)",
    "",
    headline,
    "",
    `- Counted lines (excl. lockfiles/generated): ${summary.countedLines}`,
    `- Raw lines (all files): ${summary.rawLines}`,
    `- Excluded lines: ${summary.excludedLines} (lockfile ${summary.excludedByReason.lockfile}, generated ${summary.excludedByReason.generated})`,
    `- Files counted / excluded: ${summary.filesCounted} / ${summary.filesExcluded}`,
    "",
    "Split oversized work into stacked, verifiable PRs. See knowledge/delivery/stacked-prs.md.",
    "This report never fails CI.",
  ];
  return `${lines.join("\n")}\n`;
}

function usage() {
  console.log(`Usage: node scripts/pr-size.mjs [--base <ref>] [--head <ref>]

Advisory changed-LOC report. Excludes lockfiles and generated/vendored paths.
Warns at ${WARN_LINES} counted lines; flags above ${FLAG_LINES}.
Always exits 0 on size findings (advisory only).`);
}

function parseArgs(argv) {
  const options = { base: undefined, head: "HEAD" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      usage();
      process.exit(0);
    }
    if (arg === "--base" || arg === "--head") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      options[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    throw new Error(`unknown argument '${arg}'`);
  }
  return options;
}

function resolveDefaultBase() {
  for (const candidate of ["origin/main", "main"]) {
    const probe = spawnSync(
      "git",
      ["rev-parse", "--verify", "--quiet", candidate],
      { encoding: "utf8", env: scrubGitEnv() },
    );
    if (probe.status === 0) return candidate;
  }
  return "HEAD~1";
}

function readNumstat(base, head) {
  const result = spawnSync(
    "git",
    ["diff", "--numstat", `${base}...${head}`],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: scrubGitEnv() },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git diff --numstat failed: ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result.stdout;
}

function main(argv) {
  const options = parseArgs(argv);
  const base = options.base ?? resolveDefaultBase();
  const head = options.head ?? "HEAD";
  const numstat = readNumstat(base, head);
  const summary = summarizeDiff(parseNumstat(numstat));
  process.stdout.write(formatReport(summary));
  // Advisory: size never fails the process.
  process.exitCode = 0;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`pr-size: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
