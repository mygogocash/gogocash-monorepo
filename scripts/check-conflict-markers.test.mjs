// Contract for check-conflict-markers.mjs (#5307).
//
// `git add` marks a conflicted file resolved whether or not its markers are
// gone, and the commit then carries them. The pre-commit hook runs this check
// on the lines the commit adds, so a leftover marker is refused before it is
// committed. Markdown underlines a heading with `=======`, so that line alone
// is not a marker.
//
// Every test runs the real script against a throwaway git repo, because the
// behaviour under test is what `git diff --cached` shows.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { findConflictMarkers } from "./check-conflict-markers.mjs";

const script = fileURLToPath(new URL("./check-conflict-markers.mjs", import.meta.url));
const preCommit = fileURLToPath(new URL("../.githooks/pre-commit", import.meta.url));

// Built, not typed, so no line of this file starts with a marker.
const OURS = `${"<".repeat(7)} HEAD`;
const SPLIT = "=".repeat(7);
const THEIRS = `${">".repeat(7)} origin/main`;

// A hook that runs these tests must not point the fixture repos at its own.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" });
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "conflict-markers-"));
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", root], { env });
  return root;
}

function write(root, relative, contents) {
  const full = join(root, relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
}

function stage(root, ...paths) {
  git(root, "add", "--", ...paths);
}

function commit(root) {
  git(
    root,
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    "base",
  );
}

function runChecker(root) {
  return spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8", env });
}

/** A repo with one committed file, so later stages diff against a real HEAD. */
function repoWithBase() {
  const root = repo();
  write(root, "src/a.ts", "export const a = 1;\n");
  stage(root, "src/a.ts");
  commit(root);
  return root;
}

const lines = (...rows) => `${rows.join("\n")}\n`;

const CONFLICTED = lines(
  "export const a = 1;",
  OURS,
  "export const b = 2;",
  SPLIT,
  "export const b = 3;",
  THEIRS,
);

function withRepo(build, check) {
  const root = build();
  try {
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("check-conflict-markers > given a clean staged change > then the commit may go ahead", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", lines("export const a = 1;", "export const b = 2;"));
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test("check-conflict-markers > given a staged conflict block > then it refuses and names every marker line", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ {2}src\/a\.ts:2 /m);
    assert.match(result.stdout, /^ {2}src\/a\.ts:4 /m);
    assert.match(result.stdout, /^ {2}src\/a\.ts:6 /m);
    assert.doesNotMatch(result.stdout, /src\/a\.ts:[135] /);
  });
});

test("check-conflict-markers > given only a closing marker left behind > then it refuses", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", lines("export const a = 1;", "export const b = 3;", THEIRS));
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ {2}src\/a\.ts:3 /m);
  });
});

test("check-conflict-markers > given a Markdown heading underlined with ======= > then it passes", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "docs/guide.md", lines("Guide", SPLIT, "", "Text."));
    stage(root, "docs/guide.md");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test("check-conflict-markers > given markers only in the working tree, not staged > then it passes", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", lines("export const a = 1;", "export const b = 2;"));
    stage(root, "src/a.ts");
    write(root, "src/a.ts", CONFLICTED);

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test("check-conflict-markers > given markers the file already had and a new line elsewhere > then it passes", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");
    commit(root);
    write(root, "src/a.ts", `${CONFLICTED}export const c = 4;\n`);
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test("check-conflict-markers > given marker bytes in a binary file > then it passes", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "assets/blob.bin", Buffer.concat([Buffer.from([0, 1, 2, 10]), Buffer.from(CONFLICTED)]));
    stage(root, "assets/blob.bin");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test("check-conflict-markers > given a conflict block with CRLF line ends > then it refuses, the ======= line included", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/win.ts", CONFLICTED.replaceAll("\n", "\r\n"));
    stage(root, "src/win.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ {2}src\/win\.ts:4 /m);
  });
});

test("check-conflict-markers > given the first commit of a new repo > then it still reads the staged lines", () => {
  withRepo(repo, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ {2}src\/a\.ts:2 /m);
  });
});

test("check-conflict-markers > given colour, no-prefix and external-diff settings > then it reads the same lines", () => {
  withRepo(repoWithBase, (root) => {
    git(root, "config", "color.ui", "always");
    git(root, "config", "diff.noprefix", "true");
    git(root, "config", "diff.mnemonicPrefix", "true");
    git(root, "config", "diff.external", "/nonexistent/diff-tool");
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ {2}src\/a\.ts:2 /m);
  });
});

test("check-conflict-markers > given an added line that itself starts with ++ > then the file name does not change", () => {
  const diff = lines(
    "diff --git src/a.ts src/a.ts",
    "--- src/a.ts",
    "+++ src/a.ts",
    "@@ -1,0 +2,2 @@",
    "+++ not a header",
    `+${THEIRS}`,
  );

  const findings = findConflictMarkers(diff);

  assert.deepEqual(
    findings.map(({ file, line }) => `${file}:${line}`),
    ["src/a.ts:3"],
  );
});

test("check-conflict-markers > given a diff with context and removed lines > then line numbers count context only", () => {
  const diff = lines(
    "diff --git src/a.ts src/a.ts",
    "--- src/a.ts",
    "+++ src/a.ts",
    "@@ -1,3 +1,4 @@",
    " export const a = 1;",
    "-export const b = 2;",
    `+${OURS}`,
    " export const c = 3;",
    `+${THEIRS}`,
  );

  const findings = findConflictMarkers(diff);

  assert.deepEqual(
    findings.map(({ file, line }) => `${file}:${line}`),
    ["src/a.ts:2", "src/a.ts:4"],
  );
});

test("check-conflict-markers > given the pre-commit hook > then it runs this check on every commit", () => {
  assert.match(readFileSync(preCommit, "utf8"), /node "\$ROOT\/scripts\/check-conflict-markers\.mjs"/);
});
