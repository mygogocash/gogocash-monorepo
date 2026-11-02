// Contract for check-conflict-markers.mjs (#5307).
//
// `git add` marks a conflicted file resolved whether or not its markers are
// gone, and the commit then carries them. The pre-commit hook runs this check
// on the lines the commit adds, so a leftover marker is refused before it is
// committed. Markdown underlines a heading with `=======`, so that line alone
// is not a marker. A rebase, `--no-verify` or a checkout without the hooks
// never runs pre-commit, so CI runs the same check with `--range` on the lines
// a change adds to `main`.
//
// Every test runs the real script against a throwaway git repo, because the
// behaviour under test is what `git diff` shows.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { findConflictMarkers } from "./check-conflict-markers.mjs";

const script = fileURLToPath(new URL("./check-conflict-markers.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const ciWorkflow = join(repoRoot, ".depot/workflows/ci.yml");

// What the real pre-commit hook needs to run in a fixture repo.
const HOOK_FILES = [
  ".githooks/pre-commit",
  "scripts/check-hidden-code.mjs",
  "scripts/check-conflict-markers.mjs",
  "scripts/check-legal-placeholders.sh",
];

// Built, not typed, so no line of this file starts with a marker.
const OURS = `${"<".repeat(7)} HEAD`;
const BASE = `${"|".repeat(7)} merged common ancestors`;
const SPLIT = "=".repeat(7);
const THEIRS = `${">".repeat(7)} origin/main`;

// A hook that runs these tests must not point the fixture repos at its own.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const IDENTITY = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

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

function commit(root, message = "base") {
  git(root, ...IDENTITY, "commit", "--quiet", "--no-verify", "-m", message);
}

function runChecker(root, args = [], extraEnv = {}, entry = script) {
  return spawnSync(process.execPath, [entry, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...env, ...extraEnv },
  });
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

/** Every `file:line` the report names, in order. */
const named = (stdout) => [...stdout.matchAll(/^ {2}(.+?):(\d+) {2}/gm)].map(([, file, line]) => `${file}:${line}`);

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

/** A temporary directory, removed after `use` returns. */
function withTemp(use) {
  const dir = mkdtempSync(join(tmpdir(), "conflict-markers-aux-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
  });
});

test("check-conflict-markers > given only a closing marker left behind > then it refuses", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", lines("export const a = 1;", "export const b = 3;", THEIRS));
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:3"]);
  });
});

test("check-conflict-markers > given a diff3 leftover, the ||||||| base line and ======= without the outer markers > then it refuses", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", lines("export const a = 1;", BASE, "export const b = 1;", SPLIT, "export const b = 3;"));
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4"]);
  });
});

test("check-conflict-markers > given markers with no label after them > then it refuses", () => {
  withRepo(repoWithBase, (root) => {
    write(
      root,
      "src/a.ts",
      lines("export const a = 1;", "<".repeat(7), "export const b = 2;", "|".repeat(7), SPLIT, ">".repeat(7)),
    );
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:5", "src/a.ts:6"]);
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

test("check-conflict-markers > given a staged Markdown heading and a staged conflict in another file > then it names only the conflict's lines", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "docs/guide.md", lines("Guide", SPLIT, "", "Text."));
    write(root, "src/b.ts", CONFLICTED);
    write(root, "src/c.md", lines("Other", SPLIT));
    stage(root, "docs/guide.md", "src/b.ts", "src/c.md");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/b.ts:2", "src/b.ts:4", "src/b.ts:6"]);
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
    assert.deepEqual(named(result.stdout), ["src/win.ts:2", "src/win.ts:4", "src/win.ts:6"]);
  });
});

test("check-conflict-markers > given the first commit of a new repo > then it still reads the staged lines", () => {
  withRepo(repo, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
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
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
  });
});

test("check-conflict-markers > given a textconv filter that hides marker lines > then it still reads the raw lines", () => {
  withRepo(repoWithBase, (root) => {
    const filter = join(root, ".git", "strip-markers.sh");
    writeFileSync(filter, "#!/bin/sh\ngrep -v -E '^(<{7}|={7}|>{7})' \"$1\" || true\n");
    chmodSync(filter, 0o755);
    git(root, "config", "diff.strip.textconv", filter);
    write(root, ".gitattributes", "*.ts diff=strip\n");
    write(root, "src/a.ts", CONFLICTED);
    stage(root, ".gitattributes", "src/a.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
  });
});

test("check-conflict-markers > given a file name with a space > then the report names it without a tab", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a b.ts", CONFLICTED);
    stage(root, "src/a b.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a b.ts:2", "src/a b.ts:4", "src/a b.ts:6"]);
  });
});

test("check-conflict-markers > given a Thai file name and git quoting non-ASCII names > then the report names it as written", () => {
  withRepo(repoWithBase, (root) => {
    git(root, "config", "core.quotePath", "true");
    write(root, "src/ไทย.ts", CONFLICTED);
    stage(root, "src/ไทย.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/ไทย.ts:2", "src/ไทย.ts:4", "src/ไทย.ts:6"]);
  });
});

test("check-conflict-markers > given the script called through a symlinked folder > then it still runs the check", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = withTemp((dir) => {
      symlinkSync(dirname(script), join(dir, "scripts"));
      return runChecker(root, [], {}, join(dir, "scripts", "check-conflict-markers.mjs"));
    });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
  });
});

test("check-conflict-markers > given git cannot read the index > then it exits 2, never 0", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = runChecker(root, [], { GIT_DIR: join(root, "no-such-git-dir") });

    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /^check-conflict-markers: /);
    assert.equal(result.stdout, "");
  });
});

test("check-conflict-markers > given an unknown argument > then it exits 2", () => {
  withRepo(repoWithBase, (root) => {
    const result = runChecker(root, ["--staged"]);

    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /unknown argument: --staged/);
  });
});

test("check-conflict-markers > given --range over a commit that added a conflict block > then it refuses and names the lines", () => {
  withRepo(repoWithBase, (root) => {
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");
    commit(root, "a rebase pick that kept the markers");

    const result = runChecker(root, ["--range", "HEAD~1..HEAD"]);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^check-conflict-markers: HEAD~1\.\.HEAD: FAILED$/m);
    assert.deepEqual(named(result.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
  });
});

test("check-conflict-markers > given --range HEAD^1..HEAD on a merge commit > then it reads what the merged branch adds, as CI does", () => {
  withRepo(repoWithBase, (root) => {
    git(root, "switch", "--quiet", "-c", "topic");
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");
    commit(root, "topic keeps the markers");
    git(root, "switch", "--quiet", "main");
    write(root, "src/c.ts", "export const c = 1;\n");
    stage(root, "src/c.ts");
    commit(root, "main moves on");
    git(root, ...IDENTITY, "merge", "--quiet", "--no-ff", "--no-verify", "--no-edit", "topic");

    const merged = runChecker(root, ["--range", "HEAD^1..HEAD"]);
    const mainSide = runChecker(root, ["--range", "HEAD^2..HEAD"]);

    assert.equal(merged.status, 1, merged.stdout + merged.stderr);
    assert.deepEqual(named(merged.stdout), ["src/a.ts:2", "src/a.ts:4", "src/a.ts:6"]);
    assert.equal(mainSide.status, 0, mainSide.stdout + mainSide.stderr);
  });
});

test("check-conflict-markers > given --range with a revision git does not know > then it exits 2", () => {
  withRepo(repoWithBase, (root) => {
    const result = runChecker(root, ["--range", "no-such-branch..HEAD"]);

    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /^check-conflict-markers: /);
  });
});

test("check-conflict-markers > given --range with no range, or one that git would read as an option > then it exits 2 and runs no diff", () => {
  withRepo(repoWithBase, (root) => {
    const written = join(root, "written-by-git-diff.txt");

    const missing = runChecker(root, ["--range"]);
    const optionLike = runChecker(root, ["--range", `--output=${written}`]);
    const extra = runChecker(root, ["--range", "HEAD~0..HEAD", "--cached"]);

    for (const result of [missing, optionLike, extra]) {
      assert.equal(result.status, 2, result.stdout + result.stderr);
    }
    assert.equal(existsSync(written), false);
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

test("check-conflict-markers > given a two-file diff, a Markdown heading first and a conflict second > then each line keeps its own file", () => {
  const diff = lines(
    "diff --git docs/guide.md docs/guide.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ docs/guide.md",
    "@@ -0,0 +1,2 @@",
    "+Guide",
    `+${SPLIT}`,
    "diff --git src/b.ts src/b.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ src/b.ts",
    "@@ -0,0 +1,5 @@",
    `+${OURS}`,
    "+export const b = 2;",
    `+${SPLIT}`,
    "+export const b = 3;",
    `+${THEIRS}`,
  );

  const findings = findConflictMarkers(diff);

  assert.deepEqual(
    findings.map(({ file, line }) => `${file}:${line}`),
    ["src/b.ts:1", "src/b.ts:3", "src/b.ts:5"],
  );
});

/** A repo that holds the real pre-commit hook and the scripts it runs. */
function repoWithHook() {
  const root = repo();
  for (const file of HOOK_FILES) {
    write(root, file, readFileSync(join(repoRoot, file)));
    chmodSync(join(root, file), 0o755);
  }
  write(root, "src/a.ts", "export const a = 1;\n");
  stage(root, ...HOOK_FILES, "src/a.ts");
  commit(root);
  git(root, "config", "core.hooksPath", ".githooks");
  return root;
}

/** `git commit` with the hooks on, and a gitleaks that finds nothing. */
function commitThroughHook(root) {
  return withTemp((bin) => {
    writeFileSync(join(bin, "gitleaks"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "gitleaks"), 0o755);
    const PATH = [bin, dirname(process.execPath), env.PATH].join(delimiter);
    return spawnSync("git", ["-C", root, ...IDENTITY, "commit", "-m", "through the hook"], {
      encoding: "utf8",
      env: { ...env, PATH },
    });
  });
}

test("check-conflict-markers > given the real pre-commit hook and a clean staged change > then git commit goes through", () => {
  withRepo(repoWithHook, (root) => {
    const before = git(root, "rev-parse", "HEAD");
    write(root, "src/a.ts", lines("export const a = 1;", "export const b = 2;"));
    stage(root, "src/a.ts");

    const result = commitThroughHook(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.notEqual(git(root, "rev-parse", "HEAD"), before);
    assert.match(result.stderr, /check-conflict-markers: index: clean\./);
  });
});

test("check-conflict-markers > given the real pre-commit hook and a staged conflict block > then git commit is refused and HEAD stays put", () => {
  withRepo(repoWithHook, (root) => {
    const before = git(root, "rev-parse", "HEAD");
    write(root, "src/a.ts", CONFLICTED);
    stage(root, "src/a.ts");

    const result = commitThroughHook(root);

    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.equal(git(root, "rev-parse", "HEAD"), before);
    assert.match(result.stderr, /check-conflict-markers: index: FAILED/);
  });
});

test("check-conflict-markers > given CI's changes job > then every PR and main push runs the range check, and nothing softens it", () => {
  const ci = readFileSync(ciWorkflow, "utf8");
  const start = ci.indexOf("\n  changes:\n");
  assert.ok(start >= 0, "ci.yml must keep its changes job");
  const rest = ci.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  const changes = next < 0 ? rest : rest.slice(0, next + 1);

  // The range reads HEAD's first parent, so the checkout must fetch it.
  assert.match(changes, /^ {10}fetch-depth: 2$/m);
  const step = /^ {6}- name: Conflict markers[^\n]*\n((?: {8}[^\n]*\n)*)/m.exec(changes);
  assert.ok(step, "the changes job must have a Conflict markers step");
  assert.equal(step[1], "        run: node scripts/check-conflict-markers.mjs --range HEAD^1..HEAD\n");
});
