// The --out containment shared by census.mjs and synthetic-preview-seed.mjs
// (lib/out-path.mjs): an output path is inside the repository when it or an
// existing ancestor has the device and inode of this checkout, the main
// checkout or any worktree, however the path is spelled.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { insideAny, realPathOf, repositoryRootIdentities } from "../lib/out-path.mjs";

const git = (cwd, ...args) =>
  execFileSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-C", cwd, ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );

/** A scratch directory holding a main checkout with one linked worktree. */
function repository() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "out-path-")));
  const main = join(base, "main");
  const worktree = join(base, "linked");
  git(base, "-c", "init.defaultBranch=main", "init", "--quiet", main);
  git(main, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "--quiet", "-b", "linked", worktree);
  return { base, main, worktree };
}

test("realPathOf resolves the nearest existing ancestor and keeps the missing tail", () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "out-path-")));
  try {
    mkdirSync(join(base, "real"));
    symlinkSync(join(base, "real"), join(base, "link"));
    assert.equal(realPathOf(join(base, "link", "new", "file.gz")), join(base, "real", "new", "file.gz"));
    assert.equal(realPathOf(join(base, "real")), join(base, "real"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the roots are the main checkout and every worktree, seen from either side", () => {
  const { base, main, worktree } = repository();
  try {
    for (const from of [main, worktree]) {
      const roots = repositoryRootIdentities(from);
      assert.equal(roots.size, 2, from);
      assert.ok(insideAny(join(main, "out", "x.gz"), roots), from);
      assert.ok(insideAny(join(worktree, "deep", "er", "x.gz"), roots), from);
      assert.ok(!insideAny(join(base, "elsewhere", "x.gz"), roots), from);
      assert.ok(!insideAny(base, roots), from);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a symbolic link into the repository is inside it; a link out of it is not", () => {
  const { base, main, worktree } = repository();
  try {
    const roots = repositoryRootIdentities(worktree);
    mkdirSync(join(base, "outside"));
    symlinkSync(main, join(base, "to-main"));
    symlinkSync(join(base, "outside"), join(worktree, "to-outside"));
    // insideAny walks the path as spelled; realPathOf is what the CLIs pass it.
    assert.ok(insideAny(realPathOf(join(base, "to-main", "x.gz")), roots));
    assert.ok(insideAny(join(base, "to-main"), roots));
    assert.ok(!insideAny(realPathOf(join(worktree, "to-outside", "x.gz")), roots));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a directory that is not a repository is its own only root", () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "out-path-")));
  try {
    const roots = repositoryRootIdentities(base);
    assert.equal(roots.size, 1);
    assert.ok(insideAny(join(base, "x.gz"), roots));
    assert.equal(repositoryRootIdentities(join(base, "missing")).size, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
