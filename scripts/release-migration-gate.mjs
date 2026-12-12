#!/usr/bin/env node
/**
 * release-migration-gate: a release that changes the Postgres schema reaches
 * production only on a read-only check of that exact commit (#9080, PR C1).
 *
 * WHAT. The production promote (.depot/workflows/promote.yml) moves
 * `production` to the exact preview commit a human names. When the migration
 * folder (apps/api/src/data-access/postgres/migrations) differs between
 * production and that commit, the release carries a schema change: its code
 * may read a table or a column that production does not have yet. This script
 * decides whether the release may go. Its verdicts:
 *
 * - no-schema-change: no migration file differs, so no check is needed.
 * - passed: the read-only check (`npm run pg:migrate:verify`, connected as the
 *   verifier login, which may read the migration ledger and nothing else) read
 *   the release commit's own migration folder, and production's ledger matches
 *   it: no file pending or changed, and no ledger name without a file.
 * - missing: no check ran for the release commit.
 * - stale: the check names another commit, or its report lists other files
 *   than the release commit has (another name, or other bytes).
 * - failed: the check exited without a verify report, or its exit code
 *   disagrees with its report.
 * - drift: the report shows a file pending or changed, or a ledger name with no
 *   file. The release waits until production matches it.
 *
 * Only no-schema-change and passed exit 0. Every other verdict exits 1, and so
 * does any error reading git or the evidence: the gate fails closed.
 *
 * WHY THE RELEASE COMMIT'S BYTES. The workflow runs main's checker on a copy of
 * the release commit's migration folder. The report lists each file with the
 * SHA-256 of its bytes (migration-runner.ts), so the script recomputes those
 * hashes from the release commit in git and requires the same names and bytes.
 * A report made from any other folder, main's included, reads as stale.
 *
 * COMMANDS.
 *   scope --base <sha> --release <sha> [--github-output <file>]
 *     Names the migration files that differ, and writes schema_change=true or
 *     schema_change=false.
 *   check --base <sha> --release <sha> --evidence-dir <dir>
 *         [--github-output <file>] [--summary <file>]
 *     Decides as above, and writes verdict=<verdict>.
 *
 * EVIDENCE. The folder the workflow's check step writes:
 *   commit       the commit whose migration folder the check read
 *   exit-code    the exit code of `npm run pg:migrate:verify`
 *   report.json  its standard output, the verify report (migrate-cli.ts)
 *
 * It reads git and files only: no database, no network and no secret.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

export const MIGRATIONS_DIR = "apps/api/src/data-access/postgres/migrations";

const FULL_SHA = /^[0-9a-f]{40}$/;
const FLAGS = ["--base", "--release", "--evidence-dir", "--github-output", "--summary"];
const USAGE =
  "usage: release-migration-gate.mjs scope|check --base <sha> --release <sha> " +
  "[--evidence-dir <dir>] [--github-output <file>] [--summary <file>]";

// git with an argument list, never a shell. Blob bytes come back as a Buffer.
// scrubGitEnv drops every inherited GIT_* key: under a git hook, GIT_DIR
// would point these reads at the hook's repository instead of cwd's.
function runGit(cwd, args, { binary = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    env: scrubGitEnv(),
    encoding: binary ? "buffer" : "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`git ${args[0]} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    const stderr = String(result.stderr ?? "").trim();
    throw new Error(`git ${args[0]} exited ${result.status}${stderr ? `: ${stderr}` : ""}`);
  }
  return result.stdout;
}

function requireCommit(git, sha, flag) {
  if (!FULL_SHA.test(sha ?? "")) throw new Error(`${flag} must be a full 40-hex commit SHA`);
  try {
    git(["cat-file", "-e", `${sha}^{commit}`]);
  } catch {
    throw new Error(`${flag} ${sha} is not a commit in this clone`);
  }
}

/** The migration paths that differ between two commits, sorted. */
export function migrationChanges(git, base, release) {
  // --no-renames lists a moved file under both of its paths: each is a change.
  const out = git(["diff", "--name-only", "-z", "--no-renames", base, release, "--", `${MIGRATIONS_DIR}/`]);
  return out.split("\0").filter(Boolean).sort();
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The release commit's migration files as the runner reads them: each name and the SHA-256 of its bytes. */
export function releaseMigrationFiles(git, release) {
  // The runner reads the folder's own entries that end in .sql in any case.
  const listing = git(["ls-tree", "-z", release, "--", `${MIGRATIONS_DIR}/`]);
  const files = [];
  for (const entry of listing.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [, type, object] = entry.slice(0, tab).split(" ");
    const name = path.posix.basename(entry.slice(tab + 1));
    if (type !== "blob" || !name.toLowerCase().endsWith(".sql")) continue;
    const bytes = git(["cat-file", "blob", object], { binary: true });
    files.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return files.sort(byName);
}

/** What the check step wrote, or null when it wrote no commit (no check ran). */
export function readEvidence(dir) {
  if (!dir || !existsSync(path.join(dir, "commit"))) return null;
  const read = (file) => {
    const at = path.join(dir, file);
    return existsSync(at) ? readFileSync(at, "utf8") : null;
  };
  const exitText = (read("exit-code") ?? "").trim();
  return {
    commit: (read("commit") ?? "").trim(),
    exitCode: /^\d+$/.test(exitText) ? Number(exitText) : null,
    output: read("report.json") ?? "",
  };
}

const isNameList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");

/** The verify report in the check's output, or null when the output is not one. */
export function parseVerifyReport(output) {
  let report;
  try {
    report = JSON.parse(output);
  } catch {
    return null;
  }
  if (report === null || typeof report !== "object" || report.mode !== "verify") return null;
  const { files, drift } = report;
  const fileShape = (file) =>
    file !== null && typeof file === "object" && typeof file.name === "string" && typeof file.sha256 === "string";
  if (!Array.isArray(files) || !files.every(fileShape)) return null;
  if (drift === null || typeof drift !== "object") return null;
  if (!isNameList(drift.pending) || !isNameList(drift.changed) || !isNameList(drift.missing)) return null;
  if (typeof report.inSync !== "boolean" || typeof report.expectedHead !== "string") return null;
  return report;
}

// Why the report cannot be the release commit's: another name, other bytes or
// another head. Null when it lists exactly the release commit's files.
function folderMismatch(report, releaseFiles) {
  const reported = new Map(report.files.map((file) => [file.name, file.sha256]));
  const release = new Set(releaseFiles.map((file) => file.name));
  const extra = [...reported.keys()].filter((name) => !release.has(name)).sort();
  if (extra.length > 0) return `its report lists ${extra.join(", ")}, which the release commit does not have`;
  const absent = releaseFiles.filter((file) => !reported.has(file.name)).map((file) => file.name);
  if (absent.length > 0) return `its report lacks ${absent.join(", ")}, which the release commit has`;
  if (report.files.length !== releaseFiles.length) {
    return `its report lists ${report.files.length} files and the release commit has ${releaseFiles.length}`;
  }
  const other = releaseFiles.filter((file) => reported.get(file.name) !== file.sha256).map((file) => file.name);
  if (other.length > 0) return `its report hashes other bytes than the release commit for ${other.join(", ")}`;
  const head = releaseFiles.length > 0 ? releaseFiles[releaseFiles.length - 1].name : "(none)";
  if (report.expectedHead !== head) return `its report expects ${report.expectedHead}, and the release commit ends at ${head}`;
  return null;
}

// The drift a report shows, from its drift lists and its file statuses both.
function driftLines(report) {
  const union = (listed, status) =>
    [...new Set([...listed, ...report.files.filter((file) => file.status === status).map((file) => file.name)])].sort();
  const pending = union(report.drift.pending, "pending");
  const changed = union(report.drift.changed, "changed");
  const missing = [...new Set(report.drift.missing)].sort();
  const lines = [];
  if (pending.length > 0) {
    lines.push(
      `Pending on production: ${pending.join(", ")}. Apply them to production first (the founder's go;` +
        " .depot/workflows/README.md, Production schema gate), then dispatch this promote again.",
    );
  }
  if (changed.length > 0) {
    lines.push(`Changed since production applied them: ${changed.join(", ")}. An applied migration must never change.`);
  }
  if (missing.length > 0) {
    lines.push(`Recorded on production with no file in the release: ${missing.join(", ")}.`);
  }
  if (lines.length === 0 && report.inSync !== true) {
    lines.push("The report says production is not in sync, and names no file.");
  }
  return lines;
}

/**
 * The gate itself, pure: whether the release may go.
 * `changed` are the migration paths that differ from production; `releaseFiles`
 * the release commit's files ({ name, sha256 }, sorted); `evidence` what the
 * check step wrote ({ commit, exitCode, output }), or null.
 */
export function decideRelease({ releaseSha, changed, releaseFiles, evidence }) {
  if (changed.length === 0) {
    return { ok: true, verdict: "no-schema-change", lines: ["No migration file differs from production: no schema check is needed."] };
  }
  const changedLine = `${changed.length} migration file(s) differ from production: ${changed
    .map((file) => path.posix.basename(file))
    .join(", ")}.`;
  const refuse = (verdict, ...lines) => ({ ok: false, verdict, lines: [changedLine, ...lines] });
  if (evidence === null) return refuse("missing", `No schema check ran for ${releaseSha}.`);
  if (evidence.commit !== releaseSha) {
    return refuse("stale", `The schema check read commit ${evidence.commit || "(none)"}, not the release ${releaseSha}.`);
  }
  const report = parseVerifyReport(evidence.output);
  if (report === null) {
    return refuse("failed", `The schema check exited ${evidence.exitCode ?? "(unknown)"} with no verify report.`);
  }
  const mismatch = folderMismatch(report, releaseFiles);
  if (mismatch !== null) return refuse("stale", `The schema check read another migration folder: ${mismatch}.`);
  const drift = driftLines(report);
  if (drift.length > 0) return refuse("drift", ...drift);
  if (evidence.exitCode !== 0) {
    return refuse("failed", `The schema check exited ${evidence.exitCode ?? "(unknown)"} although its report shows no drift.`);
  }
  return {
    ok: true,
    verdict: "passed",
    lines: [
      changedLine,
      `Production's migration ledger matches the release: it ends at ${report.expectedHead}, and nothing is pending, changed or missing.`,
    ],
  };
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  if (command !== "scope" && command !== "check") throw new Error(USAGE);
  const options = {};
  for (let at = 0; at < rest.length; at += 2) {
    const flag = rest[at];
    if (!FLAGS.includes(flag) || rest[at + 1] === undefined) throw new Error(`unknown or incomplete argument ${flag}. ${USAGE}`);
    options[flag.slice(2)] = rest[at + 1];
  }
  return { command, options };
}

const short = (sha) => sha.slice(0, 10);

/** Runs a command; returns the exit code: 0, or 1 for a refusal or any error. */
export function main(argv, { cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  const git = (args, options) => runGit(cwd, args, options);
  // Read before parseArguments can refuse, pairing flags the way it does, so
  // a check whose arguments are refused still leaves verdict=error.
  const command = argv[0];
  let githubOutput;
  for (let at = 1; at < argv.length; at += 2) {
    if (argv[at] === "--github-output") githubOutput = argv[at + 1];
  }
  try {
    const { options } = parseArguments(argv);
    requireCommit(git, options.base, "--base");
    requireCommit(git, options.release, "--release");
    const changed = migrationChanges(git, options.base, options.release);
    if (command === "scope") {
      if (options["github-output"]) {
        appendFileSync(options["github-output"], `schema_change=${changed.length > 0}\n`);
      }
      log(
        changed.length > 0
          ? `release-migration-gate: ${changed.length} migration file(s) differ between ${short(options.base)} and ${short(options.release)}: ${changed.map((file) => path.posix.basename(file)).join(", ")}.`
          : `release-migration-gate: no migration file differs between ${short(options.base)} and ${short(options.release)}.`,
      );
      return 0;
    }
    const evidence = changed.length > 0 ? readEvidence(options["evidence-dir"]) : null;
    const releaseFiles = changed.length > 0 ? releaseMigrationFiles(git, options.release) : [];
    const decision = decideRelease({ releaseSha: options.release, changed, releaseFiles, evidence });
    if (options["github-output"]) appendFileSync(options["github-output"], `verdict=${decision.verdict}\n`);
    if (options.summary) {
      const body = decision.lines.map((line) => `- ${line}`).join("\n");
      appendFileSync(options.summary, `## Production schema gate\n- Verdict: \`${decision.verdict}\`\n${body}\n`);
    }
    if (decision.ok) {
      log(`release-migration-gate: ${decision.verdict}.`);
      for (const line of decision.lines) log(line);
      return 0;
    }
    // lines[0] names the changed files; lines[1] is the first reason.
    error(`::error::release-migration-gate: ${decision.verdict}. ${decision.lines[1] ?? decision.lines[0]}`);
    for (const line of decision.lines) error(line);
    return 1;
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    // A check that could not decide still leaves a verdict, and it never passes.
    if (command === "check" && githubOutput) {
      try {
        appendFileSync(githubOutput, "verdict=error\n");
      } catch {
        // The exit code below still refuses.
      }
    }
    error(`::error::release-migration-gate: ${message}`);
    return 1;
  }
}

// Node runs the main module from its real path while process.argv[1] keeps any
// symlink, so compare real paths (as scripts/lint-postgres-migrations.mjs does).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
