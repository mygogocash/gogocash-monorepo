// Contract for sweep-hidden-payload.mjs (#2785).
//
// The sweep reads every origin/* branch tip straight from the object store and
// prints one row per branch and file: the known carrier paths always, plus any
// JS/TS config file that trips a rule. It must never print the payload itself,
// never check out or execute anything, and never write to a ref.
//
// Payloads here are assembled at runtime so this file never matches the
// scanner that guards the repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("./sweep-hidden-payload.mjs", import.meta.url),
);

// The real 72-byte clean file, so the known-clean-size check applies.
const CLEAN_POSTCSS =
  'module.exports = {\n  plugins: {\n    "@tailwindcss/postcss": {},\n  },\n};\n';
// A visible tail, then 3,089 spaces, then a long run of code with a marker.
const MARKER = ["SECRET", "PAYLOAD", "TEXT"].join("_");
const hiddenTail = () =>
  " ".repeat(3089) + `${MARKER};` + "x=x+1;".repeat(60);

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
}

function write(root, relative, contents) {
  const full = join(root, relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
}

function commitAll(root, message) {
  git(root, "add", "-A");
  git(
    root,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "--quiet",
    "-m",
    message,
  );
  return git(root, "rev-parse", "HEAD").trim();
}

/** A repo whose refs/remotes/origin/* mimic a clone with three branches. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sweep-payload-"));
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", root]);
  write(root, "apps/admin/postcss.config.js", CLEAN_POSTCSS);
  write(root, "apps/api/src/app.ts", "export const ok = 1;\n");
  const clean = commitAll(root, "clean");

  write(root, "apps/admin/postcss.config.js", CLEAN_POSTCSS.trimEnd() + hiddenTail() + "\n");
  const infected = commitAll(root, "infected postcss");

  git(root, "checkout", "--quiet", "-b", "side", clean);
  write(root, "packages/ui/vite.config.mjs", "export default {}" + hiddenTail() + "\n");
  const sideInfected = commitAll(root, "infected other config");

  git(root, "update-ref", "refs/remotes/origin/main", infected);
  git(root, "update-ref", "refs/remotes/origin/clean-branch", clean);
  git(root, "update-ref", "refs/remotes/origin/feature/side", sideInfected);
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return root;
}

function run(root, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("reports one verdict per branch and exits 1 when any branch is infected", () => {
  const root = fixture();
  const result = run(root, "--json");
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.branches_scanned, 3);
  assert.deepEqual(
    report.branches.map((b) => [b.branch, b.state]).sort(),
    [
      ["origin/clean-branch", "clean"],
      ["origin/feature/side", "infected"],
      ["origin/main", "infected"],
    ],
  );
});

test("lists the known carrier path on every branch, with size and state", () => {
  const root = fixture();
  const report = JSON.parse(run(root, "--json").stdout);
  const postcss = report.rows.filter(
    (r) => r.file === "apps/admin/postcss.config.js",
  );
  const byBranch = Object.fromEntries(postcss.map((r) => [r.branch, r]));
  assert.equal(byBranch["origin/clean-branch"].state, "clean");
  assert.equal(byBranch["origin/clean-branch"].size, CLEAN_POSTCSS.length);
  assert.equal(byBranch["origin/main"].state, "infected");
  assert.ok(byBranch["origin/main"].size > 3000);
  assert.ok(byBranch["origin/main"].rules.includes("CONCEALED"));
  assert.ok(byBranch["origin/main"].max_line > 3089);
  // Known paths that do not exist on a branch are shown as absent.
  const babel = report.rows.find(
    (r) => r.file === "apps/app/babel.config.js" && r.branch === "origin/main",
  );
  assert.equal(babel.state, "absent");
});

test("finds an infected config file outside the known list", () => {
  const root = fixture();
  const report = JSON.parse(run(root, "--json").stdout);
  const extra = report.rows.find((r) => r.file === "packages/ui/vite.config.mjs");
  assert.equal(extra.branch, "origin/feature/side");
  assert.equal(extra.state, "infected");
});

test("never prints the payload, in table or JSON form", () => {
  const root = fixture();
  for (const args of [[], ["--json"], ["--infected-only"]]) {
    const result = run(root, ...args);
    assert.ok(!result.stdout.includes(MARKER), `payload leaked with ${args}`);
    assert.ok(!result.stdout.includes("x=x+1"), `payload leaked with ${args}`);
    assert.ok(!result.stderr.includes(MARKER));
  }
});

test("prints a readable table by default and changes no ref", () => {
  const root = fixture();
  const before = git(root, "for-each-ref");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /branch\s+\|\s+file\s+\|\s+size\s+\|\s+state/);
  assert.match(result.stdout, /origin\/main\s+\|\s+apps\/admin\/postcss\.config\.js\s+\|\s+\d+\s+\|\s+infected/);
  assert.match(result.stdout, /3 branch\(es\) scanned, 2 infected/);
  assert.equal(git(root, "for-each-ref"), before);
});

test("exits 0 on a fully clean set of branches", () => {
  const root = fixture();
  const result = run(root, "--prefix", "refs/remotes/origin/clean-branch");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 branch\(es\) scanned, 0 infected/);
});

test("refuses anything that would write, and unknown flags", () => {
  const root = fixture();
  for (const flag of ["--fix", "--delete", "--push", "--nope"]) {
    const result = run(root, flag);
    assert.equal(result.status, 2, flag);
  }
});
