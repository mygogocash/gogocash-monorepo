// Promote-chain guard contract (knowledge/delivery/deploy-lanes.md).
//
// The promote chain is main -> preview -> production via `git merge --ff-only`.
// A direct commit to preview or production makes the fast-forward impossible,
// and at that point the ONLY safe answers are "stop" or "reconcile by hand" —
// never --force, never a merge strategy that discards the money branch.
//
// These tests build throwaway git repos with a real `origin` remote, so they
// exercise the actual fetch/ancestry path with no network and never touch the
// checkout they run from.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const promoteScript = resolve(repoRoot, "scripts/promote.sh");
const ambientGitVariables = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
  "GIT_QUARANTINE_PATH",
];

function isolatedGitEnv(env = process.env) {
  return scrubGitEnv(env);
}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...isolatedGitEnv(),
      GIT_AUTHOR_NAME: "Promote Test",
      GIT_AUTHOR_EMAIL: "promote@test.invalid",
      GIT_COMMITTER_NAME: "Promote Test",
      GIT_COMMITTER_EMAIL: "promote@test.invalid",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
}

function commit(cwd, message) {
  git(cwd, "commit", "--allow-empty", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD").trim();
}

/**
 * Builds an `origin` bare repo plus a working clone.
 * `shape` decides how preview/production relate to main.
 */
function makeFixture(shape) {
  const root = mkdtempSync(join(tmpdir(), "promote-fixture-"));
  const originDir = join(root, "origin.git");
  const workDir = join(root, "work");

  git(root, "init", "--bare", "-q", "--initial-branch=main", originDir);
  git(root, "clone", "-q", originDir, workDir);
  git(workDir, "symbolic-ref", "HEAD", "refs/heads/main");

  commit(workDir, "base");
  git(workDir, "branch", "-f", "preview");
  git(workDir, "branch", "-f", "production");

  if (shape === "clean") {
    // main moves ahead; preview and production stay ancestors. Both lanes
    // fast-forward.
    commit(workDir, "feature on main");
  } else if (shape === "diverged-production") {
    // Someone committed directly to production AND main moved on. Neither
    // branch is an ancestor of the other — the real repo's situation.
    commit(workDir, "feature on main");
    git(workDir, "branch", "-f", "preview", "main");
    git(workDir, "checkout", "-q", "production");
    commit(workDir, "hotfix committed straight to production");
    git(workDir, "checkout", "-q", "main");
  } else if (shape === "identical") {
    // Nothing to promote — already up to date.
  } else {
    throw new Error(`unknown fixture shape ${shape}`);
  }

  git(workDir, "push", "-q", "origin", "main", "preview", "production");
  return { root, originDir, workDir };
}

function runPromote(cwd, args, options = {}) {
  const fixtureRoot = resolve(cwd, "..");
  const binDir = join(fixtureRoot, "bin");
  mkdirSync(binDir, { recursive: true });

  const sourceCommits = ["origin/main", "origin/preview"].map((source) =>
    git(cwd, "rev-parse", source).trim(),
  );
  for (const sourceCommit of sourceCommits) {
    writeFileSync(
      join(fixtureRoot, `pulls-${sourceCommit}.json`),
      JSON.stringify([
        {
          number: 42,
          state: "closed",
          merged_at: new Date().toISOString(),
          merge_commit_sha: sourceCommit,
          user: { login: "implementation-author" },
          head: { sha: "c".repeat(40) },
        },
      ]),
    );
  }

  const checks = options.checks ?? [
    { id: 1, name: "CI gate", status: "completed", conclusion: "success" },
    {
      id: 2,
      name: "Release readiness · DevSecOps",
      status: "completed",
      conclusion: "success",
    },
  ];
  const checksPath = join(fixtureRoot, "checks.json");
  const reviewsPath = join(fixtureRoot, "reviews.json");
  // A check run with no app named is one Depot Checks (on .depot/check-run-apps.json) posted;
  // release-readiness.mjs reads every page, as `gh api --paginate --slurp` returns them.
  const runs = checks.map((check) => ("app" in check ? check : { ...check, app: { id: 4964980 } }));
  writeFileSync(checksPath, JSON.stringify([{ total_count: runs.length, check_runs: runs }]));
  writeFileSync(
    reviewsPath,
    JSON.stringify([
      {
        id: 1,
        state: "APPROVED",
        submitted_at: new Date().toISOString(),
        user: { login: "independent-reviewer" },
        commit_id: "c".repeat(40),
        html_url:
          "https://github.com/mygogocash/gogocash-monorepo/pull/42#pullrequestreview-1",
      },
    ]),
  );
  const pullCases = sourceCommits
    .map(
      (sourceCommit) =>
        `  *"/commits/${sourceCommit}/pulls?"*) exec cat "${join(fixtureRoot, `pulls-${sourceCommit}.json`)}" ;;`,
    )
    .join("\n");
  writeFileSync(
    join(binDir, "gh"),
    `#!/usr/bin/env bash
set -euo pipefail
endpoint="\${@: -1}"
case "$endpoint" in
  *"/check-runs?"*)
    [[ "$*" == *"--paginate"* && "$*" == *"--slurp"* ]] || { echo "check runs must be read on every page" >&2; exit 2; }
    exec cat "${checksPath}"
    ;;
${pullCases}
  *"/pulls/42/reviews?"*) exec cat "${reviewsPath}" ;;
  *"/collaborators/"*"/permission"*)
    # Reviewer is admin (trusted Approve). Author stays non-admin so failed CI
    # still blocks unless a dedicated admin-author fixture is used.
    login="\${endpoint##*/collaborators/}"
    login="\${login%/permission}"
    if [[ "\$login" == "independent-reviewer" ]]; then
      exec printf '%s' '{"permission":"admin","user":{"login":"independent-reviewer"}}'
    fi
    exec printf '%s' "{\"permission\":\"write\",\"user\":{\"login\":\"\$login\"}}"
    ;;
  *)
    echo "unexpected endpoint: $endpoint" >&2
    exit 2
    ;;
esac
`,
  );
  chmodSync(join(binDir, "gh"), 0o755);

  const env = {
    ...isolatedGitEnv(),
    GIT_CONFIG_GLOBAL: "/dev/null",
    PATH: `${binDir}:${process.env.PATH}`,
    PROMOTE_GITHUB_REPOSITORY: "mygogocash/gogocash-monorepo",
  };

  return spawnSync("bash", [promoteScript, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, ...options.env },
  });
}

const fixtures = [];
function fixture(shape) {
  const made = makeFixture(shape);
  fixtures.push(made.root);
  return made;
}

test.after(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

test("promotion fixtures discard ambient repository variables", () => {
  const isolated = isolatedGitEnv({
    PATH: process.env.PATH,
    GIT_DIR: "/real/repository/.git",
    GIT_WORK_TREE: "/real/repository",
    GIT_OBJECT_DIRECTORY: "/real/repository/.git/objects",
    GIT_COMMON_DIR: "/real/repository/.git",
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "/real/repository/.git/objects/alternate",
    GIT_INDEX_FILE: "/real/repository/.git/index",
    GIT_PREFIX: "scripts/",
    GIT_QUARANTINE_PATH: "/real/repository/.git/quarantine",
  });

  assert.equal(isolated.PATH, process.env.PATH);
  for (const variable of ambientGitVariables) {
    assert.equal(isolated[variable], undefined);
  }
});

test("promote --dry-run > given target is an ancestor of source > then it reports PROMOTABLE and exits 0", () => {
  const { workDir } = fixture("clean");

  const result = runPromote(workDir, ["preview", "--dry-run"]);

  assert.equal(
    result.status,
    0,
    `expected exit 0, got ${result.status}\n${result.stdout}${result.stderr}`,
  );
  assert.match(result.stdout, /PROMOTABLE/);
  assert.match(result.stdout, /main -> preview/);
});

test("promote --dry-run > given diverged branches > then it exits non-zero and names both divergence counts", () => {
  const { workDir } = fixture("diverged-production");

  const result = runPromote(workDir, ["production", "--dry-run"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, `expected failure, got 0\n${output}`);
  assert.match(output, /NOT PROMOTABLE/);
  // Both sides of the divergence must be reported — "behind by N" alone hides
  // the commits that would be lost to a --force.
  assert.match(output, /origin\/production[\s\S]*1 commit/);
  assert.match(output, /origin\/preview[\s\S]*1 commit/);
});

test("promote --dry-run > given diverged branches > then it refuses to suggest force or a non-ff strategy", () => {
  const { workDir } = fixture("diverged-production");

  const output = (() => {
    const r = runPromote(workDir, ["production", "--dry-run"]);
    return `${r.stdout}${r.stderr}`;
  })();

  assert.doesNotMatch(output, /--force|-X ours|-X theirs|push -f/);
});

test("promote --dry-run > given any lane > then it moves no branch and leaves HEAD where it was", () => {
  const { workDir, originDir } = fixture("diverged-production");
  // Scoped to branch refs on purpose: the script is REQUIRED to fetch, and a
  // fetch legitimately writes remote-tracking bookkeeping (origin/HEAD). What
  // must not move is a branch — local or on the remote.
  const branches = () =>
    git(workDir, "show-ref", "--heads").trim() +
    "\n" +
    ["main", "preview", "production"]
      .map((b) => `${git(workDir, "rev-parse", `origin/${b}`).trim()} ${b}`)
      .join("\n");
  const before = {
    head: git(workDir, "rev-parse", "--abbrev-ref", "HEAD").trim(),
    branches: branches(),
    originRefs: git(originDir, "show-ref").trim(),
  };

  runPromote(workDir, ["production", "--dry-run"]);
  runPromote(workDir, ["preview", "--dry-run"]);

  assert.equal(git(workDir, "rev-parse", "--abbrev-ref", "HEAD").trim(), before.head);
  assert.equal(branches(), before.branches, "a branch moved during a dry run");
  assert.equal(git(originDir, "show-ref").trim(), before.originRefs, "origin was written to");
});

test("promote --dry-run > given nothing to promote > then it says already up to date and exits 0", () => {
  const { workDir } = fixture("identical");

  const result = runPromote(workDir, ["preview", "--dry-run"]);

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /already up to date/i);
});

test("promote > given an unknown lane > then it prints usage and exits non-zero", () => {
  const { workDir } = fixture("clean");

  const result = runPromote(workDir, ["staging", "--dry-run"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /Usage/);
  // `staging` is the branch the docs used to name and it does not exist.
  assert.match(output, /preview|production/);
});

test("promote > given no lane at all > then it prints usage and exits non-zero", () => {
  const { workDir } = fixture("clean");

  const result = runPromote(workDir, []);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /Usage/);
});

test("promote > given a real merge is requested with a dirty worktree > then it refuses before touching a branch", () => {
  const { workDir } = fixture("clean");
  execFileSync("bash", ["-c", "echo dirty > untracked-but-tracked.txt"], { cwd: workDir });
  git(workDir, "add", "untracked-but-tracked.txt");
  const before = git(workDir, "show-ref").trim();

  const result = runPromote(workDir, ["preview"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, `expected refusal, got 0\n${output}`);
  assert.match(output, /working tree|uncommitted/i);
  assert.equal(git(workDir, "show-ref").trim(), before, "a ref moved despite the refusal");
});

test("promote all --dry-run > given one broken lane > then it reports BOTH lanes and exits non-zero", () => {
  const { workDir } = fixture("diverged-production");

  const result = runPromote(workDir, ["all", "--dry-run"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, `expected failure, got 0\n${output}`);
  // The whole point of `all` is seeing the healthy lane and the broken one in
  // one shot; a short-circuit after the first lane would hide the divergence.
  assert.match(output, /main -> preview/);
  assert.match(output, /preview -> production/);
  assert.match(output, /NOT PROMOTABLE/);
});

test("promote all > given no --dry-run > then it refuses rather than merging two lanes at once", () => {
  const { workDir } = fixture("clean");
  const before = git(workDir, "show-ref").trim();

  const result = runPromote(workDir, ["all"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /--dry-run/);
  assert.equal(git(workDir, "show-ref").trim(), before, "a ref moved on a refused `all`");
});

test("promote > given a successful merge > then it does NOT push and tells the human to", () => {
  const { workDir, originDir } = fixture("clean");
  const originBefore = git(originDir, "show-ref").trim();

  const result = runPromote(workDir, ["preview"]);
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 0, output);
  assert.equal(
    git(workDir, "rev-parse", "preview").trim(),
    git(workDir, "rev-parse", "origin/main").trim(),
    "preview did not fast-forward to main",
  );
  assert.equal(git(originDir, "show-ref").trim(), originBefore, "the script pushed on its own");
  assert.match(output, /git push origin preview/);
});

test("promote > given a required GitHub check failed > then it blocks before moving the branch", () => {
  const { workDir } = fixture("clean");
  const previewBefore = git(workDir, "rev-parse", "preview").trim();

  const result = runPromote(workDir, ["preview"], {
    checks: [
      { id: 1, name: "CI gate", status: "completed", conclusion: "failure" },
      {
        id: 2,
        name: "Release readiness · DevSecOps",
        status: "completed",
        conclusion: "success",
      },
    ],
  });
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /CI gate[\s\S]*failure/);
  assert.match(output, /promote blocked/i);
  assert.equal(git(workDir, "rev-parse", "preview").trim(), previewBefore);
});
