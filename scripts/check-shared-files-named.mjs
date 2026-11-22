// Shared-file check for a Part.
//
// A changed file is shared when it sits outside the Part's own module (pass
// that folder as --own) or when it matches a pattern below. The patterns are
// section 1 of the lane brief. Each one stays shared even inside --own,
// except the Part's own specs and recordings, which --own excludes.
//
//   node scripts/check-shared-files-named.mjs --base origin/main --body-file <file>
//
// Prints `shared files: N of M named`, then each shared path the body does
// not name. Exits 1 when N is not M, or when the body has no
// "Shared files edited" line.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

// The shared test recorder. An edit here is read by every recorded suite.
const TEST_SUPPORT = /^apps\/api\/src\/test-support\//;

// Any fixtures directory, including one inside the Part's own module.
const FIXTURES = /(?:^|\/)fixtures\//;

// Secret scanner config, at the repo root or nested.
const GITLEAKS = /(?:^|\/)\.gitleaks\.toml$/;

// Knip config. It decides which files the unused-export scan sees.
const KNIP = /(?:^|\/)knip\.json$/;

// Semgrep scanner config.
const SEMGREP = /(?:^|\/)\.semgrep\.ya?ml$|(?:^|\/)semgrep\.ya?ml$/;

// Lint baselines. A new suppression hides a finding from every later run.
const LINT_BASELINES = /^scripts\/lint-baselines\//;

// Package manifests and lockfiles, at any directory.
const PACKAGES =
  /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/;

// Root scripts. The Part's module lives under apps/api/src, so these are shared.
const SCRIPTS = /^scripts\//;

// Migration docs, including the per-module call-site rows.
const MIGRATION_DOCS = /^docs\/migration\//;

// Another module's specs or recordings. A path under --own is the Part's own.
const SPEC_OR_RECORDING =
  /^apps\/api\/src\/.+\.(?:spec\.ts|recorded\.[^/]+|contract\.[^/]+|test\.[^/]+)$/;

const ALWAYS_SHARED = [
  TEST_SUPPORT,
  FIXTURES,
  GITLEAKS,
  KNIP,
  SEMGREP,
  LINT_BASELINES,
  PACKAGES,
  SCRIPTS,
  MIGRATION_DOCS,
];

function fail(message) {
  process.stderr.write(`check-shared-files-named: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  let base = "";
  let head = "HEAD";
  let bodyFile = "";
  let filesFrom = "";
  let own = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.includes("\0")) fail("NUL in an argument");
    const take = (name) => {
      const value = arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : argv[(i += 1)];
      if (!value || value.startsWith("--")) fail(`${name} needs a value`);
      if (value.includes("\0")) fail(`NUL in ${name}`);
      return value;
    };
    if (arg === "--base" || arg.startsWith("--base=")) base = take("--base");
    else if (arg === "--head" || arg.startsWith("--head=")) head = take("--head");
    else if (arg === "--body-file" || arg.startsWith("--body-file=")) bodyFile = take("--body-file");
    else if (arg === "--files-from" || arg.startsWith("--files-from=")) filesFrom = take("--files-from");
    else if (arg === "--own" || arg.startsWith("--own=")) own = take("--own");
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "usage: node scripts/check-shared-files-named.mjs --base <ref> --body-file <file> [--head <ref>] [--own <prefix>] [--files-from <file>]\n",
      );
      process.exit(0);
    } else fail(`unknown argument ${arg}`);
  }
  if (!bodyFile) fail("--body-file is required");
  if (!filesFrom && !base) fail("--base is required unless --files-from is set");
  return { base, head, bodyFile, filesFrom, own: own.replace(/^\.\//, "").replace(/\/$/, "") };
}

function changedFiles(args) {
  if (args.filesFrom) {
    let text;
    try {
      text = readFileSync(args.filesFrom, "utf8");
    } catch (error) {
      fail(`could not read ${args.filesFrom}: ${error.message}`);
    }
    if (text.includes("\0")) fail("NUL in --files-from");
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  }
  try {
    const out = execFileSync(
      "git",
      ["diff", "--name-only", `${args.base}...${args.head}`],
      { cwd: repoRoot, encoding: "utf8" },
    );
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (error) {
    fail(`git diff failed: ${error.stderr || error.message}`);
  }
}

export function isShared(file, own) {
  const posix = file.split(path.sep).join("/");
  if (ALWAYS_SHARED.some((pattern) => pattern.test(posix))) return true;
  if (SPEC_OR_RECORDING.test(posix)) {
    return !(own && (posix === own || posix.startsWith(`${own}/`)));
  }
  if (own && (posix === own || posix.startsWith(`${own}/`))) return false;
  return true;
}

function sharedSection(body) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes("Shared files edited"));
  if (start < 0) return null;
  const collected = [lines[start]];
  const bullet = /^\s*[-*]\s+/.test(lines[start]);
  const indent = lines[start].match(/^\s*/)[0].length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^#{1,6}\s/.test(line)) break;
    if (bullet && /^\s*[-*]\s+/.test(line) && line.match(/^\s*/)[0].length <= indent) break;
    collected.push(line);
  }
  return collected.join("\n");
}

function namesPath(section, file) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w./-])${escaped}(?![\\w./-])`).test(section);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let body;
  try {
    body = readFileSync(args.bodyFile, "utf8");
  } catch (error) {
    fail(`could not read ${args.bodyFile}: ${error.message}`);
  }
  if (body.includes("\0")) fail("NUL in the body");
  const section = sharedSection(body);
  const shared = changedFiles(args)
    .filter((file) => isShared(file, args.own))
    .sort();
  if (section === null) {
    process.stdout.write(`shared files: 0 of ${shared.length} named\n`);
    process.stdout.write("missing Shared files edited\n");
    for (const file of shared) process.stdout.write(`${file}\n`);
    process.exit(1);
  }
  const unnamed = shared.filter((file) => !namesPath(section, file));
  const named = shared.length - unnamed.length;
  process.stdout.write(`shared files: ${named} of ${shared.length} named\n`);
  for (const file of unnamed) process.stdout.write(`${file}\n`);
  if (named !== shared.length) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
