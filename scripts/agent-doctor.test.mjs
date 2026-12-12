// agent-doctor — lockfile / tooling drift detection (Sprint W44 D1 / GOG-29).
//
// Agents skip hooks when knip/expo are stale vs package-lock.json. These tests
// pin the detection logic with fake lockfiles and installed versions — no
// network, no real npm ci.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";
import {
  BUN_LOCKFILES,
  LOCK_HASH_STAMP,
  WATCHED_PACKAGES,
  diagnose,
  installFix,
  lockfileMatchesMergeBase,
  lockfilePackageVersion,
  needsNpmCi,
  sha256Hex,
} from "./agent-doctor.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("sha256Hex is stable for the same lockfile bytes", () => {
  const a = sha256Hex('{"lockfileVersion":3}\n');
  const b = sha256Hex('{"lockfileVersion":3}\n');
  const c = sha256Hex('{"lockfileVersion":3}\n ');
  assert.equal(a, b);
  assert.equal(a.length, 64);
  assert.notEqual(a, c);
});

test("needsNpmCi is true when the stamp is missing or differs", () => {
  const hash = sha256Hex("lock");
  assert.equal(needsNpmCi(hash, null), true);
  assert.equal(needsNpmCi(hash, undefined), true);
  assert.equal(needsNpmCi(hash, ""), true);
  assert.equal(needsNpmCi(hash, "deadbeef"), true);
  assert.equal(needsNpmCi(hash, hash), false);
});

test("lockfilePackageVersion reads node_modules/<pkg> from a lock object", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  assert.equal(lockfilePackageVersion(lock, "knip"), "6.41.0");
  assert.equal(lockfilePackageVersion(lock, "expo"), "58.0.7");
  assert.equal(lockfilePackageVersion(lock, "turbo"), "2.11.9");
  assert.equal(lockfilePackageVersion(lock, "missing"), null);
});

test("diagnose reports knip/expo/turbo drift with an npm ci fix", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  const problems = diagnose({
    nodeVersion: "v24.10.0",
    enginesNode: ">=24",
    lockfile: lock,
    installed: { knip: "6.34.0", expo: "57.0.0", turbo: "2.11.9" },
    gitleaksOnPath: true,
  });
  const ids = problems.map((p) => p.id);
  assert.deepEqual(ids.sort(), ["expo", "knip"]);
  for (const problem of problems) {
    assert.match(problem.message, /package-lock\.json|lockfile/i);
    assert.equal(problem.fix, "npm ci");
  }
});

test("diagnose is clean when versions match and gitleaks is present", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  const problems = diagnose({
    nodeVersion: "v26.8.2",
    enginesNode: ">=24",
    lockfile: lock,
    installed: { knip: "6.41.0", expo: "58.0.7", turbo: "2.11.9" },
    gitleaksOnPath: true,
  });
  assert.deepEqual(problems, []);
});

test("diagnose reports Node below engines and missing gitleaks", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  const problems = diagnose({
    nodeVersion: "v22.11.0",
    enginesNode: ">=24",
    lockfile: lock,
    installed: { knip: "6.41.0", expo: "58.0.7", turbo: "2.11.9" },
    gitleaksOnPath: false,
  });
  const byId = Object.fromEntries(problems.map((p) => [p.id, p]));
  assert.ok(byId.node);
  assert.match(byId.node.message, />=24/);
  assert.match(byId.node.fix, /nvm|Node|24/i);
  assert.ok(byId.gitleaks);
  assert.match(byId.gitleaks.fix, /gitleaks|cloud-install/i);
});

test("diagnose treats a missing installed package as drift", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  const problems = diagnose({
    nodeVersion: "v24.1.0",
    enginesNode: ">=24",
    lockfile: lock,
    installed: { knip: null, expo: "58.0.7", turbo: "2.11.9" },
    gitleaksOnPath: true,
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].id, "knip");
  assert.equal(problems[0].fix, "npm ci");
});

test("diagnose names bun install as the fix when Bun is on PATH and the lockfile matches the merge base", () => {
  const lock = {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  };
  const problems = diagnose({
    nodeVersion: "v24.10.0",
    enginesNode: ">=24",
    lockfile: lock,
    installed: { knip: "6.34.0", expo: "58.0.7", turbo: null },
    gitleaksOnPath: true,
    bunOnPath: true,
    lockfileMatchesBase: true,
  });
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "bun install");
});

test("installFix keeps npm ci for a machine without Bun, such as a Cursor cloud VM", () => {
  assert.equal(installFix(false), "npm ci");
  assert.equal(installFix(false, true), "npm ci");
});

const cleanInstall = {
  nodeVersion: "v24.10.0",
  enginesNode: ">=24",
  lockfile: { packages: { "node_modules/knip": { version: "6.41.0" } } },
  installed: { knip: "6.41.0" },
  gitleaksOnPath: true,
};

test("diagnose refuses a Bun lockfile, because Bun would install from it instead of package-lock.json", () => {
  const problems = diagnose({
    ...cleanInstall,
    bunOnPath: true,
    bunLockfiles: ["bun.lock"],
    lockfileMatchesBase: true,
  });
  assert.deepEqual(
    problems.map((p) => [p.id, p.fix]),
    [["bun-lockfile", "rm bun.lock && bun install"]],
  );
  assert.match(problems[0].message, /bun\.lock exists/);
});

test("diagnose lists every Bun lockfile it finds in the one fix", () => {
  const problems = diagnose({
    ...cleanInstall,
    bunOnPath: true,
    bunLockfiles: BUN_LOCKFILES,
    lockfileMatchesBase: true,
  });
  assert.equal(problems[0].fix, "rm bun.lock bun.lockb && bun install");
});

test("diagnose ignores a Bun lockfile on a machine without Bun, where npm never reads it", () => {
  assert.deepEqual(
    diagnose({ ...cleanInstall, bunOnPath: false, bunLockfiles: ["bun.lock"] }),
    [],
  );
});

test("diagnose is clean for a Bun machine with no Bun lockfile", () => {
  assert.deepEqual(
    diagnose({ ...cleanInstall, bunOnPath: true, bunLockfiles: [] }),
    [],
  );
});

// Which command the doctor prints, bun install or npm ci.
//
// Bun runs the install scripts of a package in trustedDependencies at whatever version the
// lockfile names, while npm's allowScripts approves exact versions, and the hygiene check that
// compares the two runs at pre-push and in CI, after an install. A branch that changes
// package-lock.json can name a version nobody approved, so the doctor offers Bun only when the
// lockfile is known to be the one at the merge base with origin/main, and names npm ci for a
// changed lockfile and when it cannot tell.

const driftOnBunMachine = {
  nodeVersion: "v24.10.0",
  enginesNode: ">=24",
  lockfile: {
    packages: {
      "node_modules/knip": { version: "6.41.0" },
      "node_modules/expo": { version: "58.0.7" },
      "node_modules/turbo": { version: "2.11.9" },
    },
  },
  installed: { knip: "6.34.0", expo: "58.0.7", turbo: null },
  gitleaksOnPath: true,
  bunOnPath: true,
};

test("installFix names bun install only when Bun is on PATH and the lockfile matches the merge base", () => {
  assert.equal(installFix(true, true), "bun install");
  assert.equal(installFix(true, false), "npm ci");
  assert.equal(installFix(false, true), "npm ci");
  assert.equal(installFix(false, false), "npm ci");
});

test("installFix names npm ci when it was not told whether the lockfile matches", () => {
  assert.equal(installFix(true), "npm ci");
  assert.equal(installFix(true, undefined), "npm ci");
  assert.equal(installFix(true, null), "npm ci");
  assert.equal(installFix(true, "yes"), "npm ci");
});

test("diagnose names npm ci on a Bun machine when the lockfile differs from the merge base", () => {
  const problems = diagnose({ ...driftOnBunMachine, lockfileMatchesBase: false });
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "npm ci");
});

test("diagnose names npm ci on a Bun machine when it cannot tell whether the lockfile differs", () => {
  const problems = diagnose(driftOnBunMachine);
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "npm ci");
});

test("diagnose puts npm ci after the removal of a Bun lockfile unless the lockfile is known to match", () => {
  for (const extra of [{}, { lockfileMatchesBase: false }]) {
    const problems = diagnose({
      ...cleanInstall,
      bunOnPath: true,
      bunLockfiles: BUN_LOCKFILES,
      ...extra,
    });
    assert.equal(problems[0].fix, "rm bun.lock bun.lockb && npm ci");
  }
});

test("what diagnose passes and fails does not depend on the lockfile comparison", () => {
  const shape = (problems) => problems.map(({ id, message }) => ({ id, message }));
  const scenarios = [
    { ...cleanInstall, bunOnPath: true },
    { ...cleanInstall, bunOnPath: true, bunLockfiles: ["bun.lock"] },
    { ...cleanInstall, bunOnPath: false, bunLockfiles: ["bun.lock"] },
    { ...cleanInstall, nodeVersion: "v22.11.0", gitleaksOnPath: false },
    driftOnBunMachine,
    { ...driftOnBunMachine, bunOnPath: false },
  ];
  for (const scenario of scenarios) {
    const expected = shape(diagnose(scenario));
    for (const lockfileMatchesBase of [true, false]) {
      assert.deepEqual(shape(diagnose({ ...scenario, lockfileMatchesBase })), expected);
    }
  }
});

// Temporary repositories. origin/main is made by hand to point at the first commit, so nothing
// touches the network, and every GIT_* variable is dropped so a pre-push hook's GIT_DIR cannot
// send these commands to the real checkout.
const fixtureEnv = {
  ...scrubGitEnv(),
  GIT_AUTHOR_NAME: "Doctor Test",
  GIT_AUTHOR_EMAIL: "doctor@example.com",
  GIT_COMMITTER_NAME: "Doctor Test",
  GIT_COMMITTER_EMAIL: "doctor@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const lockBase = '{"lockfileVersion":3,"packages":{"node_modules/knip":{"version":"6.41.0"}}}\n';
const lockBumped =
  '{"lockfileVersion":3,"packages":{"node_modules/knip":{"version":"6.41.0"},"node_modules/left-pad":{"version":"1.3.0"}}}\n';

function fixtureGit(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: fixtureEnv }).trim();
}

// realpathSync: on macOS tmpdir() is behind a symlink, and the doctor starts only when its own path
// and the path node resolved for it are the same.
function fixtureDir(t, prefix) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function commitFile(root, name, content, message) {
  writeFileSync(join(root, name), content);
  fixtureGit(root, "add", name);
  fixtureGit(root, "commit", "-q", "-m", message);
}

// package.json, package-lock.json and notes.txt committed on main, and a feature branch checked out.
function makeRepo(t, { originMain = true } = {}) {
  const root = fixtureDir(t, "agent-doctor-repo-");
  fixtureGit(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "package.json"), '{"name":"doctor-fixture","engines":{"node":">=1"}}\n');
  writeFileSync(join(root, "package-lock.json"), lockBase);
  writeFileSync(join(root, "notes.txt"), "one\n");
  fixtureGit(root, "add", "package.json", "package-lock.json", "notes.txt");
  fixtureGit(root, "commit", "-q", "-m", "base");
  if (originMain) fixtureGit(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  fixtureGit(root, "switch", "-q", "-c", "feature");
  return root;
}

// main moves on and changes the lockfile, as another pull request would, and the feature branch
// is checked out again.
function mainBumpsTheLockfile(root) {
  fixtureGit(root, "switch", "-q", "main");
  commitFile(root, "package-lock.json", lockBumped, "main bumps a dependency");
  fixtureGit(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  fixtureGit(root, "switch", "-q", "feature");
}

test("lockfileMatchesMergeBase is true on a branch that leaves package-lock.json alone", (t) => {
  const root = makeRepo(t);
  assert.equal(lockfileMatchesMergeBase(root), true);
  commitFile(root, "notes.txt", "two\n", "edit another file");
  assert.equal(lockfileMatchesMergeBase(root), true);
});

test("lockfileMatchesMergeBase is false once the branch changes package-lock.json", (t) => {
  const root = makeRepo(t);
  commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
  assert.equal(lockfileMatchesMergeBase(root), false);
});

test("lockfileMatchesMergeBase is false for a change to package-lock.json that is not committed", (t) => {
  const root = makeRepo(t);
  writeFileSync(join(root, "package-lock.json"), lockBumped);
  assert.equal(lockfileMatchesMergeBase(root), false);
});

test("lockfileMatchesMergeBase is false when package-lock.json is gone", (t) => {
  const root = makeRepo(t);
  rmSync(join(root, "package-lock.json"));
  assert.equal(lockfileMatchesMergeBase(root), false);
});

test("lockfileMatchesMergeBase compares with the merge base, not the tip of origin/main", (t) => {
  // Another pull request changed the lockfile on main. This branch has not merged it, so the
  // branch itself did not change anything an install would put on disk.
  const root = makeRepo(t);
  mainBumpsTheLockfile(root);
  assert.equal(lockfileMatchesMergeBase(root), true);
});

test("lockfileMatchesMergeBase does not count a lockfile change that came from main", (t) => {
  const root = makeRepo(t);
  mainBumpsTheLockfile(root);
  commitFile(root, "notes.txt", "two\n", "work on the branch");
  fixtureGit(root, "merge", "-q", "--no-edit", "origin/main");
  assert.equal(lockfileMatchesMergeBase(root), true);
  commitFile(root, "package-lock.json", lockBase, "the branch changes the lockfile back");
  assert.equal(lockfileMatchesMergeBase(root), false);
});

test("lockfileMatchesMergeBase is false when it cannot tell", (t) => {
  // No origin/main to compare with.
  assert.equal(lockfileMatchesMergeBase(makeRepo(t, { originMain: false })), false);

  // The merge base has a package.json but no package-lock.json, and an untracked lockfile would
  // not show in git diff. The base has to have package.json, so that asking it about the wrong
  // file would not fail by itself.
  const noLock = fixtureDir(t, "agent-doctor-nolock-");
  fixtureGit(noLock, "init", "-q", "-b", "main");
  commitFile(noLock, "package.json", "{}\n", "base");
  fixtureGit(noLock, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(noLock, "package-lock.json"), lockBase);
  assert.equal(lockfileMatchesMergeBase(noLock), false);

  // Not a git repository, and a directory that is not there.
  const plain = fixtureDir(t, "agent-doctor-plain-");
  writeFileSync(join(plain, "package-lock.json"), lockBase);
  assert.equal(lockfileMatchesMergeBase(plain), false);
  assert.equal(lockfileMatchesMergeBase(join(plain, "missing")), false);
});

// A copy of the doctor in the fixture repository (it finds the repository from its own location),
// run with a stand-in gitleaks and a stand-in bun first on PATH. The stand-in bun fails when `bun`
// is false, so a real Bun on this machine cannot change the result.
function runDoctor(root, { bun }) {
  for (const file of ["agent-doctor.mjs", "lib/scrub-git-env.mjs"]) {
    const target = join(root, "scripts", file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repoRoot, "scripts", file), target);
  }
  const bin = join(root, "stand-in-bin");
  mkdirSync(bin);
  for (const [name, status] of [
    ["gitleaks", 0],
    ["bun", bun ? 0 : 1],
  ]) {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexit ${status}\n`);
    chmodSync(file, 0o755);
  }
  return spawnSync(process.execPath, [join(root, "scripts", "agent-doctor.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...fixtureEnv, PATH: `${bin}${delimiter}${process.env.PATH}` },
  });
}

function installKnip(root, version) {
  const dir = join(root, "node_modules", "knip");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "knip", version })}\n`);
}

test("the doctor prints bun install when Bun is on PATH and package-lock.json matches the merge base", (t) => {
  const result = runDoctor(makeRepo(t), { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /knip is missing from node_modules/);
  assert.match(result.stderr, /\n {4}fix: bun install\n/);
});

test("the doctor prints npm ci, not bun install, on a branch that changes package-lock.json", (t) => {
  const root = makeRepo(t);
  commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
  const result = runDoctor(root, { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: npm ci\n/);
  assert.doesNotMatch(result.stderr, /bun install/);
});

test("the doctor prints npm ci when it cannot compare with origin/main", (t) => {
  const result = runDoctor(makeRepo(t, { originMain: false }), { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: npm ci\n/);
  assert.doesNotMatch(result.stderr, /bun install/);
});

test("the doctor prints npm ci on a machine without Bun", (t) => {
  const result = runDoctor(makeRepo(t), { bun: false });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: npm ci\n/);
});

test("the doctor puts npm ci after the removal of a stray Bun lockfile on a branch that changes package-lock.json", (t) => {
  const root = makeRepo(t);
  commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
  writeFileSync(join(root, "bun.lock"), "");
  const result = runDoctor(root, { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: rm bun\.lock && npm ci\n/);
  assert.doesNotMatch(result.stderr, /bun install/);
});

test("the doctor still passes a matching install, whether or not the branch changes package-lock.json", (t) => {
  for (const changesTheLockfile of [false, true]) {
    const root = makeRepo(t);
    if (changesTheLockfile) {
      commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
    }
    installKnip(root, "6.41.0");
    const result = runDoctor(root, { bun: true });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\[agent-doctor\] ok/);
    assert.equal(result.stderr, "");
  }
});

test("WATCHED_PACKAGES covers knip, turbo, and expo", () => {
  assert.deepEqual([...WATCHED_PACKAGES].sort(), ["expo", "knip", "turbo"]);
});

test("LOCK_HASH_STAMP is node_modules/.lock-hash", () => {
  assert.equal(LOCK_HASH_STAMP, "node_modules/.lock-hash");
});

test("cloud-start.sh re-runs npm ci when the lockfile stamp drifts", () => {
  const start = readFileSync(resolve(repoRoot, ".cursor/cloud-start.sh"), "utf8");
  assert.match(start, /node_modules\/\.lock-hash/);
  assert.match(start, /package-lock\.json/);
  assert.match(start, /npm ci/);
  assert.match(start, /sha256sum|agent-doctor/);
});

test("cloud-install.sh installs pinned gitleaks 8.30.1", () => {
  const install = readFileSync(
    resolve(repoRoot, ".cursor/cloud-install.sh"),
    "utf8",
  );
  assert.match(install, /VERSION=8\.30\.1|gitleaks.*8\.30\.1/);
  assert.match(install, /gitleaks/);
});

test("pre-push runs agent-doctor before knip", () => {
  const prePush = readFileSync(resolve(repoRoot, ".githooks/pre-push"), "utf8");
  const doctor = prePush.search(/agent-doctor\.mjs/);
  const knip = prePush.search(/npm exec -- knip/);
  assert.ok(doctor >= 0, "pre-push must invoke agent-doctor.mjs");
  assert.ok(knip >= 0, "pre-push must still run knip");
  assert.ok(
    doctor < knip,
    "agent-doctor must run before knip so drift is reported clearly",
  );
});
