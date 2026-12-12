// Tests for scripts/release-migration-gate.mjs, the production schema gate
// (#9080 PR C1). No database and no network: the verify reports are built here
// in the shape migrate-cli.ts prints, and git runs in throwaway repositories.
//
// Run: node --test scripts/release-migration-gate.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { MIGRATIONS_DIR, decideRelease, parseVerifyReport } from "./release-migration-gate.mjs";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

const script = fileURLToPath(new URL("./release-migration-gate.mjs", import.meta.url));
const RELEASE = "a".repeat(40);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const BASE_FILES = {
  "0001_core_users.sql": "CREATE TABLE users (id bigint PRIMARY KEY);\n",
  "0002_orders.sql": "CREATE TABLE orders (id bigint PRIMARY KEY);\n",
};
const NEW_FILE = { "0003_order_notes.sql": "ALTER TABLE orders ADD COLUMN note text;\n" };
const RELEASE_TEXTS = { ...BASE_FILES, ...NEW_FILE };
const filesOf = (texts) =>
  Object.keys(texts)
    .sort()
    .map((name) => ({ name, sha256: sha256(texts[name]) }));

// A report as `npm run pg:migrate:verify` prints it: the dry run's report plus
// the heads, inSync and the drift (migrate-cli.ts toVerifyReport).
function verifyReport(texts, { pending = [], changed = [], missing = [] } = {}) {
  const files = filesOf(texts).map(({ name, sha256: hash }) => ({
    name,
    status: pending.includes(name) ? "pending" : changed.includes(name) ? "changed" : "applied",
    sha256: hash,
    ...(changed.includes(name) ? { recordedSha256: "0".repeat(64) } : {}),
  }));
  const recorded = [...files.filter((file) => file.status !== "pending").map((file) => file.name), ...missing].sort();
  const count = (status) => files.filter((file) => file.status === status).length;
  return {
    target: "db.example.test/neondb",
    schema: "public",
    mode: "verify",
    files,
    missing,
    appliedNow: [],
    counts: { applied: count("applied"), pending: count("pending"), changed: count("changed"), missing: missing.length },
    expectedHead: files[files.length - 1].name,
    liveHead: recorded.length > 0 ? recorded[recorded.length - 1] : null,
    inSync: pending.length === 0 && changed.length === 0 && missing.length === 0,
    drift: { pending, changed, missing },
  };
}

const CHANGED = [`${MIGRATIONS_DIR}/0003_order_notes.sql`];
const decide = (evidence, { changed = CHANGED, releaseFiles = filesOf(RELEASE_TEXTS) } = {}) =>
  decideRelease({ releaseSha: RELEASE, changed, releaseFiles, evidence });
const evidenceOf = (report, exitCode = 0, commit = RELEASE) => ({
  commit,
  exitCode,
  output: typeof report === "string" ? report : JSON.stringify(report, null, 2),
});

test("a release with no schema change passes without any evidence", () => {
  const decision = decide(null, { changed: [] });
  assert.equal(decision.ok, true);
  assert.equal(decision.verdict, "no-schema-change");
});

test("a schema change passes on an in-sync report of the release commit's own folder", () => {
  const decision = decide(evidenceOf(verifyReport(RELEASE_TEXTS)));
  assert.equal(decision.ok, true, decision.lines.join("\n"));
  assert.equal(decision.verdict, "passed");
  assert.match(decision.lines.join("\n"), /ends at 0003_order_notes\.sql/);
});

test("a schema change with no evidence is missing", () => {
  const decision = decide(null);
  assert.deepEqual([decision.ok, decision.verdict], [false, "missing"]);
  assert.match(decision.lines.join("\n"), new RegExp(`No schema check ran for ${RELEASE}`));
});

test("evidence of another commit is stale, even when its report is in sync", () => {
  const decision = decide(evidenceOf(verifyReport(RELEASE_TEXTS), 0, "b".repeat(40)));
  assert.deepEqual([decision.ok, decision.verdict], [false, "stale"]);
  assert.match(decision.lines.join("\n"), /read commit b{40}, not the release a{40}/);
});

test("a report of another migration folder is stale: another file set, other bytes or another head", () => {
  const cases = [
    ["main's folder, one file ahead", { ...RELEASE_TEXTS, "0004_later.sql": "SELECT 1;\n" }, /lists 0004_later\.sql, which the release commit does not have/],
    ["production's folder, one file behind", BASE_FILES, /lacks 0003_order_notes\.sql, which the release commit has/],
    ["other bytes for one file", { ...RELEASE_TEXTS, "0002_orders.sql": "CREATE TABLE orders (id int);\n" }, /other bytes than the release commit for 0002_orders\.sql/],
  ];
  for (const [label, texts, reason] of cases) {
    const decision = decide(evidenceOf(verifyReport(texts)));
    assert.deepEqual([decision.ok, decision.verdict], [false, "stale"], label);
    assert.match(decision.lines.join("\n"), reason, label);
  }
  const otherHead = { ...verifyReport(RELEASE_TEXTS), expectedHead: "0002_orders.sql" };
  const decision = decide(evidenceOf(otherHead));
  assert.deepEqual([decision.ok, decision.verdict], [false, "stale"]);
  assert.match(decision.lines.join("\n"), /expects 0002_orders\.sql, and the release commit ends at 0003_order_notes\.sql/);
});

test("a check that failed without a verify report is failed", () => {
  const dryRun = { ...verifyReport(RELEASE_TEXTS), mode: "dry-run" };
  for (const [label, output] of [
    ["no output (a refusal prints to stderr)", ""],
    ["output that is not JSON", "the migration run failed"],
    ["a dry-run report, not a verify report", JSON.stringify(dryRun)],
    ["a verify report without its drift", JSON.stringify({ ...verifyReport(RELEASE_TEXTS), drift: undefined })],
  ]) {
    const decision = decide(evidenceOf(output, 1));
    assert.deepEqual([decision.ok, decision.verdict], [false, "failed"], label);
    assert.match(decision.lines.join("\n"), /exited 1 with no verify report/, label);
  }
});

test("drift stops the release and names each file: pending, changed and recorded without a file", () => {
  const pending = decide(evidenceOf(verifyReport(RELEASE_TEXTS, { pending: ["0003_order_notes.sql"] }), 1));
  assert.deepEqual([pending.ok, pending.verdict], [false, "drift"]);
  assert.match(pending.lines.join("\n"), /Pending on production: 0003_order_notes\.sql\. Apply them to production first/);

  const changed = decide(evidenceOf(verifyReport(RELEASE_TEXTS, { changed: ["0001_core_users.sql"] }), 1));
  assert.deepEqual([changed.ok, changed.verdict], [false, "drift"]);
  assert.match(changed.lines.join("\n"), /Changed since production applied them: 0001_core_users\.sql/);

  const missing = decide(evidenceOf(verifyReport(RELEASE_TEXTS, { missing: ["0004_applied_ahead.sql"] }), 1));
  assert.deepEqual([missing.ok, missing.verdict], [false, "drift"]);
  assert.match(missing.lines.join("\n"), /Recorded on production with no file in the release: 0004_applied_ahead\.sql/);

  const notInSync = decide(evidenceOf({ ...verifyReport(RELEASE_TEXTS), inSync: false }, 1));
  assert.deepEqual([notInSync.ok, notInSync.verdict], [false, "drift"]);
  assert.match(notInSync.lines.join("\n"), /not in sync, and names no file/);
});

test("drift is read from the file statuses too, so a report with empty drift lists cannot hide a pending file", () => {
  const report = verifyReport(RELEASE_TEXTS, { pending: ["0003_order_notes.sql"] });
  const hidden = { ...report, inSync: true, drift: { pending: [], changed: [], missing: [] } };
  const decision = decide(evidenceOf(hidden, 0));
  assert.deepEqual([decision.ok, decision.verdict], [false, "drift"]);
  assert.match(decision.lines.join("\n"), /Pending on production: 0003_order_notes\.sql/);
});

test("an in-sync report with a failing or unknown exit code is failed", () => {
  for (const exitCode of [1, null]) {
    const decision = decide(evidenceOf(verifyReport(RELEASE_TEXTS), exitCode));
    assert.deepEqual([decision.ok, decision.verdict], [false, "failed"], String(exitCode));
    assert.match(decision.lines.join("\n"), /although its report shows no drift/);
  }
});

test("parseVerifyReport accepts the verify report only", () => {
  assert.equal(parseVerifyReport(JSON.stringify(verifyReport(RELEASE_TEXTS))).mode, "verify");
  for (const output of ["", "null", "[]", "{}", JSON.stringify({ ...verifyReport(RELEASE_TEXTS), inSync: "yes" })]) {
    assert.equal(parseVerifyReport(output), null, output);
  }
});

// The command, as the workflow runs it, in a throwaway repository.
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
// A hook that runs these tests must not point the fixture repositories at its own.
const env = scrubGitEnv();
const IDENTITY = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false"];
const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" }).trim();
function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, ...IDENTITY, "commit", "--quiet", "-m", message);
  return git(root, "rev-parse", "HEAD");
}
function writeMigrations(root, texts) {
  const dir = join(root, MIGRATIONS_DIR);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(texts)) writeFileSync(join(dir, name), text);
}

// base: 0001 and 0002. docs: base plus a README change. release: base plus 0003.
function fixtureRepository() {
  const root = mkdtempSync(join(tmpdir(), "release-migration-gate-"));
  roots.push(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  writeMigrations(root, BASE_FILES);
  writeFileSync(join(root, "README.md"), "fixture\n");
  const base = commitAll(root, "base");
  writeFileSync(join(root, "README.md"), "fixture, edited\n");
  const docs = commitAll(root, "docs only");
  writeMigrations(root, NEW_FILE);
  const release = commitAll(root, "release");
  const dir = join(root, MIGRATIONS_DIR);
  renameSync(join(dir, "0002_orders.sql"), join(dir, "0002_order_rows.sql"));
  const renamed = commitAll(root, "rename");
  return { root, base, docs, release, renamed };
}

function runGate(root, args, extraEnv = {}) {
  const output = join(root, `github-output-${roots.length}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(output, "");
  const result = spawnSync(process.execPath, [script, ...args, "--github-output", output], {
    cwd: root,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, outputs: readFileSync(output, "utf8") };
}

function writeEvidence(root, { commit, exitCode = 0, report }) {
  const dir = mkdtempSync(join(root, ".evidence-"));
  writeFileSync(join(dir, "commit"), `${commit}\n`);
  writeFileSync(join(dir, "exit-code"), `${exitCode}\n`);
  writeFileSync(join(dir, "report.json"), typeof report === "string" ? report : JSON.stringify(report, null, 2));
  return dir;
}

test("scope says whether the migration folder differs, and counts a rename on both paths", () => {
  const { root, base, docs, release, renamed } = fixtureRepository();
  const docsOnly = runGate(root, ["scope", "--base", base, "--release", docs]);
  assert.equal(docsOnly.status, 0, docsOnly.out);
  assert.equal(docsOnly.outputs, "schema_change=false\n");

  const added = runGate(root, ["scope", "--base", base, "--release", release]);
  assert.equal(added.status, 0, added.out);
  assert.equal(added.outputs, "schema_change=true\n");
  assert.match(added.out, /1 migration file\(s\) differ .*: 0003_order_notes\.sql\./);

  const moved = runGate(root, ["scope", "--base", release, "--release", renamed]);
  assert.equal(moved.outputs, "schema_change=true\n");
  assert.match(moved.out, /2 migration file\(s\) differ .*: 0002_order_rows\.sql, 0002_orders\.sql\./);
});

test("an inherited GIT_DIR does not point the gate at another repository", () => {
  // A git hook (the pre-push gate runs these tests) exports GIT_DIR. The
  // script must still read the repository it runs in.
  const { root, base, release } = fixtureRepository();
  const other = mkdtempSync(join(tmpdir(), "release-migration-gate-other-"));
  roots.push(other);
  git(other, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(other, "other.txt"), "another repository\n");
  commitAll(other, "another repository");

  const result = runGate(root, ["scope", "--base", base, "--release", release], { GIT_DIR: join(other, ".git") });
  assert.equal(result.status, 0, result.out);
  assert.equal(result.outputs, "schema_change=true\n");
});

test("check passes a docs-only release, and decides a schema change from the evidence folder", () => {
  const { root, base, docs, release } = fixtureRepository();
  const docsOnly = runGate(root, ["check", "--base", base, "--release", docs, "--evidence-dir", join(root, "none")]);
  assert.equal(docsOnly.status, 0, docsOnly.out);
  assert.equal(docsOnly.outputs, "verdict=no-schema-change\n");

  const summary = join(root, "summary.md");
  writeFileSync(summary, "");
  const inSync = writeEvidence(root, { commit: release, report: verifyReport(RELEASE_TEXTS) });
  const passed = runGate(root, ["check", "--base", base, "--release", release, "--evidence-dir", inSync, "--summary", summary]);
  assert.equal(passed.status, 0, passed.out);
  assert.equal(passed.outputs, "verdict=passed\n");
  assert.match(readFileSync(summary, "utf8"), /## Production schema gate\n- Verdict: `passed`/);

  const missing = runGate(root, ["check", "--base", base, "--release", release, "--evidence-dir", join(root, "none")]);
  assert.equal(missing.status, 1, missing.out);
  assert.equal(missing.outputs, "verdict=missing\n");
  assert.match(missing.out, /::error::release-migration-gate: missing\./);

  // main's checker read production's folder instead of the release's.
  const wrongFolder = writeEvidence(root, { commit: release, report: verifyReport(BASE_FILES) });
  const stale = runGate(root, ["check", "--base", base, "--release", release, "--evidence-dir", wrongFolder]);
  assert.equal(stale.status, 1, stale.out);
  assert.equal(stale.outputs, "verdict=stale\n");

  const behind = writeEvidence(root, {
    commit: release,
    exitCode: 1,
    report: verifyReport(RELEASE_TEXTS, { pending: ["0003_order_notes.sql"] }),
  });
  const drift = runGate(root, ["check", "--base", base, "--release", release, "--evidence-dir", behind]);
  assert.equal(drift.status, 1, drift.out);
  assert.equal(drift.outputs, "verdict=drift\n");
  assert.match(drift.out, /::error::release-migration-gate: drift\. Pending on production: 0003_order_notes\.sql\./);

  const refused = writeEvidence(root, { commit: release, exitCode: 1, report: "" });
  const failed = runGate(root, ["check", "--base", base, "--release", release, "--evidence-dir", refused]);
  assert.equal(failed.status, 1, failed.out);
  assert.equal(failed.outputs, "verdict=failed\n");
});

test("check fails closed with verdict=error on a SHA that is not a commit here, or a bad argument", () => {
  const { root, base } = fixtureRepository();
  const unknown = runGate(root, ["check", "--base", base, "--release", "c".repeat(40), "--evidence-dir", root]);
  assert.equal(unknown.status, 1, unknown.out);
  assert.equal(unknown.outputs, "verdict=error\n");
  assert.match(unknown.out, /--release c{40} is not a commit in this clone/);

  const short = runGate(root, ["check", "--base", base.slice(0, 10), "--release", base]);
  assert.equal(short.status, 1, short.out);
  assert.equal(short.outputs, "verdict=error\n");
  assert.match(short.out, /--base must be a full 40-hex commit SHA/);

  // An argument the check refuses still leaves the verdict; scope writes none.
  const refused = runGate(root, ["check", "--unknown", "value", "--base", base, "--release", base]);
  assert.equal(refused.status, 1, refused.out);
  assert.equal(refused.outputs, "verdict=error\n");
  assert.match(refused.out, /unknown or incomplete argument --unknown/);
  const scopeRefused = runGate(root, ["scope", "--unknown", "value", "--base", base, "--release", base]);
  assert.equal(scopeRefused.status, 1, scopeRefused.out);
  assert.equal(scopeRefused.outputs, "");

  const usage = runGate(root, ["promote", "--base", base, "--release", base]);
  assert.equal(usage.status, 1, usage.out);
  assert.equal(usage.outputs, "", "an unknown command writes no verdict");
  assert.match(usage.out, /usage: release-migration-gate\.mjs scope\|check/);
});
