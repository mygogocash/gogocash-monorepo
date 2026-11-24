// Contract for check-markdown-links.mjs (#1838).
//
// The gate guards what can ship: markdown in git's index. Build output that git
// ignores — apps/app/ios/ after one `expo run:ios` drops ~40k vendored CocoaPods
// files, READMEs with broken links included — must not be able to fail a push.
//
// Every test runs the real script against a throwaway git repo, because the
// behavior under test IS the git boundary; a plain fixture directory with no
// index cannot express "tracked".
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

const script = fileURLToPath(
  new URL("./check-markdown-links.mjs", import.meta.url),
);

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: scrubGitEnv() });

/** Throwaway git repo. Fixtures `git add` what they mean to be tracked — no commit needed; the script's source of truth is the index. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), "md-links-"));
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", root], {
    env: scrubGitEnv(),
  });
  return root;
}

function runChecker(root) {
  return spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: scrubGitEnv(),
  });
}

test("check-markdown-links > given broken links only inside gitignored build output > then the gate passes", () => {
  const root = repo();
  try {
    writeFileSync(join(root, ".gitignore"), "/ios/\n");
    writeFileSync(join(root, "README.md"), "# Clean\n\nNo links.\n");
    git(root, "add", ".gitignore", "README.md");

    // The #1838 reproduction in miniature: a vendored README whose relative
    // links point at siblings CocoaPods never ships.
    mkdirSync(join(root, "ios", "Pods"), { recursive: true });
    writeFileSync(
      join(root, "ios", "Pods", "README.md"),
      "[Examples](Examples/README.md)\n",
    );

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 markdown files, no broken links/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-markdown-links > given a new doc not yet added to the index > then it sits outside the gate", () => {
  // Deliberate, and the flip side of the test above: to git, "ignored" and
  // "never added" are the same absence from the index. A file that cannot be
  // pushed cannot break a push; it enters the gate the moment it is `git add`ed.
  const root = repo();
  try {
    writeFileSync(join(root, "README.md"), "# Clean\n");
    git(root, "add", "README.md");
    writeFileSync(join(root, "draft.md"), "[wip](./not-written-yet.md)\n");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-markdown-links > given a broken link in a tracked doc > then the gate fails and names it", () => {
  // The reason this script exists (its header: commit 916e72f5) — the rewrite
  // must not loosen the gate on the docs it was built to protect.
  const root = repo();
  try {
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "runbook.md"), "[gone](./missing.md)\n");
    git(root, "add", "docs/runbook.md");

    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /runbook\.md: broken link "\.\/missing\.md"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-markdown-links > given tracked docs whose links resolve > then it passes and counts them", () => {
  const root = repo();
  try {
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "a.md"), "[b](./b.md)\n");
    writeFileSync(join(root, "docs", "b.md"), "[up](../README.md)\n");
    writeFileSync(join(root, "README.md"), "# Root\n");
    git(root, "add", "docs/a.md", "docs/b.md", "README.md");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /3 markdown files, no broken links/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-markdown-links > given a doc deleted from the worktree but still in the index > then the run survives it", () => {
  // `git ls-files` reports the index, and a deletion lives only in the worktree
  // until committed. The checker must skip the ghost, not crash reading it.
  const root = repo();
  try {
    writeFileSync(join(root, "README.md"), "# Clean\n");
    writeFileSync(join(root, "ghost.md"), "# About to be deleted\n");
    git(root, "add", "README.md", "ghost.md");
    unlinkSync(join(root, "ghost.md"));

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 markdown files, no broken links/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-markdown-links > given a tracked-file list over 1 MiB > then it reads all of it instead of crashing with ENOBUFS", () => {
  // `git ls-files -z` comes back through execFileSync, whose default maxBuffer is 1 MiB. The real
  // list was 1,023,145 bytes on main on 19 Nov 2026 and 1,098,219 on #6402 Part 35, where this
  // check crashed with ENOBUFS in the pre-push gate (CI runs the same script, `npm run
  // check:links`). The padding here is index entries only, so nothing is written to the
  // worktree. They are not .md files, so the script drops them, but it must still be handed the
  // whole output to reach `zz-tail.md`, which sorts after every one of them.
  const root = repo();
  try {
    const emptyBlob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
      input: "",
      encoding: "utf8",
      env: scrubGitEnv(),
    }).trim();
    const padding = Array.from(
      { length: 6000 },
      (_, i) => `100644 ${emptyBlob}\tpadding/${String(i).padStart(5, "0")}-${"x".repeat(200)}.txt`,
    ).join("\n");
    execFileSync("git", ["-C", root, "update-index", "--add", "--index-info"], {
      input: `${padding}\n`,
      env: scrubGitEnv(),
    });

    writeFileSync(join(root, "a-head.md"), "# Head\n");
    writeFileSync(join(root, "zz-tail.md"), "[head](./a-head.md)\n");
    git(root, "add", "a-head.md", "zz-tail.md");

    const listBytes = execFileSync("git", ["-C", root, "ls-files", "-z"], {
      maxBuffer: 64 * 1024 * 1024,
      env: scrubGitEnv(),
    }).length;
    assert.ok(
      listBytes > 1024 * 1024,
      `the fixture must be over execFileSync's 1 MiB default, got ${listBytes} bytes`,
    );

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 markdown files, no broken links/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
