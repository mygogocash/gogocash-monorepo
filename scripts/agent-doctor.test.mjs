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
  existsSync,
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
  TRUST_LISTS,
  WATCHED_PACKAGES,
  diagnose,
  installFix,
  installInputsMatchMergeBase,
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

test("diagnose names bun install as the fix when Bun is on PATH and the install inputs match the merge base", () => {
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
    installInputsMatchBase: true,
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
    installInputsMatchBase: true,
  });
  assert.deepEqual(
    problems.map((p) => [p.id, p.fix]),
    [["bun-lockfile", "rm -f bun.lock && bun install"]],
  );
  assert.match(problems[0].message, /bun\.lock exists/);
});

test("diagnose lists every Bun lockfile it finds in the one fix", () => {
  const problems = diagnose({
    ...cleanInstall,
    bunOnPath: true,
    bunLockfiles: BUN_LOCKFILES,
    installInputsMatchBase: true,
  });
  assert.equal(problems[0].fix, "rm -f bun.lock bun.lockb && bun install");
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
// package-lock.json can name a version nobody approved, and a branch that changes either list
// changes what Bun may run. So the doctor offers Bun only when the lockfile and both lists are
// known to be the ones at the merge base with origin/main, and names npm ci for a change to any
// of them and when it cannot tell.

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

test("installFix names bun install only when Bun is on PATH and the install inputs match the merge base", () => {
  assert.equal(installFix(true, true), "bun install");
  assert.equal(installFix(true, false), "npm ci");
  assert.equal(installFix(false, true), "npm ci");
  assert.equal(installFix(false, false), "npm ci");
});

test("installFix names npm ci when it was not told whether the install inputs match", () => {
  assert.equal(installFix(true), "npm ci");
  assert.equal(installFix(true, undefined), "npm ci");
  assert.equal(installFix(true, null), "npm ci");
  assert.equal(installFix(true, "yes"), "npm ci");
});

test("installFix puts rm -f of every leftover Bun lockfile in front of the command it names", () => {
  assert.equal(installFix(true, true, ["bun.lock"]), "rm -f bun.lock && bun install");
  assert.equal(installFix(true, true, ["bun.lockb"]), "rm -f bun.lockb && bun install");
  assert.equal(installFix(true, true, BUN_LOCKFILES), "rm -f bun.lock bun.lockb && bun install");
  assert.equal(installFix(true, false, BUN_LOCKFILES), "rm -f bun.lock bun.lockb && npm ci");
  assert.equal(installFix(true, undefined, ["bun.lock"]), "rm -f bun.lock && npm ci");
  assert.equal(installFix(true, true, []), "bun install");
  assert.equal(installFix(true, true), "bun install");
});

test("installFix puts nothing in front on a machine without Bun, where nothing reads a Bun lockfile", () => {
  assert.equal(installFix(false, true, BUN_LOCKFILES), "npm ci");
  assert.equal(installFix(false, false, ["bun.lock"]), "npm ci");
});

test("a printed install fix runs a second time after the first run removed the leftovers", (t) => {
  // Several problems can print the same fix, and a person runs them one after the other.
  const dir = fixtureDir(t, "agent-doctor-fix-");
  const bin = join(dir, "stand-in-bin");
  mkdirSync(bin);
  for (const name of ["bun", "npm"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  for (const installInputsMatchBase of [true, false]) {
    const fix = installFix(true, installInputsMatchBase, BUN_LOCKFILES);
    for (const name of BUN_LOCKFILES) writeFileSync(join(dir, name), "");
    execFileSync("sh", ["-c", fix], { cwd: dir, env });
    for (const name of BUN_LOCKFILES) assert.equal(existsSync(join(dir, name)), false);
    execFileSync("sh", ["-c", fix], { cwd: dir, env });
  }
});

test("diagnose names npm ci on a Bun machine when the install inputs differ from the merge base", () => {
  const problems = diagnose({ ...driftOnBunMachine, installInputsMatchBase: false });
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "npm ci");
});

test("diagnose names npm ci on a Bun machine when it cannot tell whether the install inputs differ", () => {
  const problems = diagnose(driftOnBunMachine);
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "npm ci");
});

test("diagnose puts npm ci after the removal of a Bun lockfile unless the install inputs are known to match", () => {
  for (const extra of [{}, { installInputsMatchBase: false }]) {
    const problems = diagnose({
      ...cleanInstall,
      bunOnPath: true,
      bunLockfiles: BUN_LOCKFILES,
      ...extra,
    });
    assert.equal(problems[0].fix, "rm -f bun.lock bun.lockb && npm ci");
  }
});

test("diagnose puts the removal of a leftover Bun lockfile in front of every install fix, not only the one that names the file", () => {
  for (const [installInputsMatchBase, command] of [
    [true, "bun install"],
    [false, "npm ci"],
  ]) {
    const problems = diagnose({
      ...driftOnBunMachine,
      bunLockfiles: BUN_LOCKFILES,
      installInputsMatchBase,
    });
    assert.deepEqual(problems.map((p) => p.id).sort(), ["bun-lockfile", "knip", "turbo"]);
    for (const problem of problems) {
      assert.equal(problem.fix, `rm -f bun.lock bun.lockb && ${command}`);
    }
  }
});

test("diagnose names no Bun lockfile in the drift fixes of a machine without Bun, where npm never reads one", () => {
  const problems = diagnose({
    ...driftOnBunMachine,
    bunOnPath: false,
    bunLockfiles: BUN_LOCKFILES,
    installInputsMatchBase: true,
  });
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "npm ci");
});

test("what diagnose passes and fails does not depend on the install inputs comparison", () => {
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
    for (const installInputsMatchBase of [true, false]) {
      assert.deepEqual(shape(diagnose({ ...scenario, installInputsMatchBase })), expected);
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

// package.json with both trust lists: npm's allowScripts approves exact versions, Bun's
// trustedDependencies lists names.
const trustManifest = (changes = {}) =>
  `${JSON.stringify({
    name: "doctor-fixture",
    engines: { node: ">=1" },
    allowScripts: { "bcrypt@6.0.0": true, esbuild: false },
    trustedDependencies: ["bcrypt"],
    ...changes,
  })}\n`;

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
// With `trust`, package.json carries both trust lists.
function makeRepo(t, { originMain = true, trust = false } = {}) {
  const root = fixtureDir(t, "agent-doctor-repo-");
  fixtureGit(root, "init", "-q", "-b", "main");
  writeFileSync(
    join(root, "package.json"),
    trust ? trustManifest() : '{"name":"doctor-fixture","engines":{"node":">=1"}}\n',
  );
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

// main moves on and changes a trust list, and the feature branch is checked out again.
function mainChangesTheTrustLists(root) {
  fixtureGit(root, "switch", "-q", "main");
  commitFile(
    root,
    "package.json",
    trustManifest({ trustedDependencies: ["bcrypt", "esbuild"] }),
    "main trusts another package",
  );
  fixtureGit(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  fixtureGit(root, "switch", "-q", "feature");
}

test("installInputsMatchMergeBase is true on a branch that leaves package-lock.json alone", (t) => {
  const root = makeRepo(t);
  assert.equal(installInputsMatchMergeBase(root), true);
  commitFile(root, "notes.txt", "two\n", "edit another file");
  assert.equal(installInputsMatchMergeBase(root), true);
});

test("installInputsMatchMergeBase is false once the branch changes package-lock.json", (t) => {
  const root = makeRepo(t);
  commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false for a change to package-lock.json that is not committed", (t) => {
  const root = makeRepo(t);
  writeFileSync(join(root, "package-lock.json"), lockBumped);
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false when package-lock.json is gone", (t) => {
  const root = makeRepo(t);
  rmSync(join(root, "package-lock.json"));
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase compares with the merge base, not the tip of origin/main", (t) => {
  // Another pull request changed the lockfile on main. This branch has not merged it, so the
  // branch itself did not change anything an install would put on disk.
  const root = makeRepo(t);
  mainBumpsTheLockfile(root);
  assert.equal(installInputsMatchMergeBase(root), true);
});

test("installInputsMatchMergeBase does not count a lockfile change that came from main", (t) => {
  const root = makeRepo(t);
  mainBumpsTheLockfile(root);
  commitFile(root, "notes.txt", "two\n", "work on the branch");
  fixtureGit(root, "merge", "-q", "--no-edit", "origin/main");
  assert.equal(installInputsMatchMergeBase(root), true);
  commitFile(root, "package-lock.json", lockBase, "the branch changes the lockfile back");
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false when it cannot tell", (t) => {
  // No origin/main to compare with.
  assert.equal(installInputsMatchMergeBase(makeRepo(t, { originMain: false })), false);

  // The merge base has a package.json but no package-lock.json, and an untracked lockfile would
  // not show in git diff. The base has to have package.json, so that asking it about the wrong
  // file would not fail by itself.
  const noLock = fixtureDir(t, "agent-doctor-nolock-");
  fixtureGit(noLock, "init", "-q", "-b", "main");
  commitFile(noLock, "package.json", "{}\n", "base");
  fixtureGit(noLock, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(noLock, "package-lock.json"), lockBase);
  assert.equal(installInputsMatchMergeBase(noLock), false);

  // Not a git repository, and a directory that is not there.
  const plain = fixtureDir(t, "agent-doctor-plain-");
  writeFileSync(join(plain, "package-lock.json"), lockBase);
  assert.equal(installInputsMatchMergeBase(plain), false);
  assert.equal(installInputsMatchMergeBase(join(plain, "missing")), false);
});

test("TRUST_LISTS names the Bun and the npm list", () => {
  assert.deepEqual([...TRUST_LISTS].sort(), ["allowScripts", "trustedDependencies"]);
});

test("installInputsMatchMergeBase is true on a branch that leaves both trust lists alone, whatever else it changes", (t) => {
  const root = makeRepo(t, { trust: true });
  assert.equal(installInputsMatchMergeBase(root), true);
  commitFile(
    root,
    "package.json",
    trustManifest({ scripts: { test: "true" }, engines: { node: ">=2" } }),
    "change the rest of package.json",
  );
  assert.equal(installInputsMatchMergeBase(root), true);
  writeFileSync(join(root, "package.json"), trustManifest({ name: "renamed" }));
  assert.equal(installInputsMatchMergeBase(root), true);
});

test("installInputsMatchMergeBase is false once the branch changes trustedDependencies", (t) => {
  const root = makeRepo(t, { trust: true });
  commitFile(
    root,
    "package.json",
    trustManifest({ trustedDependencies: ["bcrypt", "left-pad"] }),
    "trust another package",
  );
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false once the branch changes allowScripts", (t) => {
  const root = makeRepo(t, { trust: true });
  commitFile(
    root,
    "package.json",
    trustManifest({ allowScripts: { "bcrypt@6.0.1": true, esbuild: false } }),
    "approve another version",
  );
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false for a change to either list that is not committed", (t) => {
  for (const change of [{ trustedDependencies: [] }, { allowScripts: {} }]) {
    const root = makeRepo(t, { trust: true });
    writeFileSync(join(root, "package.json"), trustManifest(change));
    assert.equal(installInputsMatchMergeBase(root), false);
  }
});

test("installInputsMatchMergeBase is false when the branch adds a list the merge base lacks, or removes one it has", (t) => {
  for (const change of [
    { trustedDependencies: ["bcrypt"] },
    { allowScripts: { "bcrypt@6.0.0": true } },
  ]) {
    const plain = makeRepo(t);
    commitFile(plain, "package.json", `${JSON.stringify({ name: "doctor-fixture", ...change })}\n`, "add a list");
    assert.equal(installInputsMatchMergeBase(plain), false);
  }
  for (const dropped of TRUST_LISTS) {
    const trusted = makeRepo(t, { trust: true });
    const manifest = JSON.parse(trustManifest());
    delete manifest[dropped];
    commitFile(trusted, "package.json", `${JSON.stringify(manifest)}\n`, "drop a list");
    assert.equal(installInputsMatchMergeBase(trusted), false);
  }
});

test("installInputsMatchMergeBase compares the trust lists with the merge base, not the tip of origin/main", (t) => {
  // Another pull request changed a list on main. This branch has not merged it, so the branch itself
  // did not change what Bun may run.
  const root = makeRepo(t, { trust: true });
  mainChangesTheTrustLists(root);
  assert.equal(installInputsMatchMergeBase(root), true);
});

test("installInputsMatchMergeBase does not count a trust list change that came from main", (t) => {
  const root = makeRepo(t, { trust: true });
  mainChangesTheTrustLists(root);
  commitFile(root, "notes.txt", "two\n", "work on the branch");
  fixtureGit(root, "merge", "-q", "--no-edit", "origin/main");
  assert.equal(installInputsMatchMergeBase(root), true);
  commitFile(root, "package.json", trustManifest({ trustedDependencies: [] }), "the branch changes a list");
  assert.equal(installInputsMatchMergeBase(root), false);
});

test("installInputsMatchMergeBase is false when package.json cannot be compared", (t) => {
  // The merge base has the lockfile but no package.json. The package.json here has no trust list
  // either, so reading the missing one as an empty file would make the two look the same.
  const noManifest = fixtureDir(t, "agent-doctor-nomanifest-");
  fixtureGit(noManifest, "init", "-q", "-b", "main");
  commitFile(noManifest, "package-lock.json", lockBase, "base");
  fixtureGit(noManifest, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(noManifest, "package.json"), '{"name":"doctor-fixture"}\n');
  assert.equal(installInputsMatchMergeBase(noManifest), false);

  // package.json is gone here, or is not JSON here, or was not JSON at the merge base.
  const gone = makeRepo(t, { trust: true });
  rmSync(join(gone, "package.json"));
  assert.equal(installInputsMatchMergeBase(gone), false);

  const broken = makeRepo(t, { trust: true });
  writeFileSync(join(broken, "package.json"), "{ not json");
  assert.equal(installInputsMatchMergeBase(broken), false);

  const brokenBase = fixtureDir(t, "agent-doctor-brokenbase-");
  fixtureGit(brokenBase, "init", "-q", "-b", "main");
  commitFile(brokenBase, "package-lock.json", lockBase, "lockfile");
  commitFile(brokenBase, "package.json", "{ not json", "base");
  fixtureGit(brokenBase, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(brokenBase, "package.json"), '{"name":"doctor-fixture"}\n');
  assert.equal(installInputsMatchMergeBase(brokenBase), false);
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

test("the doctor prints bun install when Bun is on PATH and the install inputs match the merge base", (t) => {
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

test("the doctor prints bun install when the lockfile and both trust lists match the merge base", (t) => {
  const result = runDoctor(makeRepo(t, { trust: true }), { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: bun install\n/);
});

test("the doctor prints npm ci, not bun install, on a branch that changes a trust list", (t) => {
  for (const change of [
    { trustedDependencies: ["bcrypt", "left-pad"] },
    { allowScripts: { "bcrypt@6.0.1": true, esbuild: false } },
  ]) {
    const root = makeRepo(t, { trust: true });
    commitFile(root, "package.json", trustManifest(change), "change a trust list");
    const result = runDoctor(root, { bun: true });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /\n {4}fix: npm ci\n/);
    assert.doesNotMatch(result.stderr, /bun install/);
  }
});

test("the doctor puts rm -f in front of every install fix it prints while a Bun lockfile is left over", (t) => {
  for (const [changesATrustList, command] of [
    [false, "bun install"],
    [true, "npm ci"],
  ]) {
    const root = makeRepo(t, { trust: true });
    if (changesATrustList) {
      commitFile(root, "package.json", trustManifest({ trustedDependencies: [] }), "change a trust list");
    }
    writeFileSync(join(root, "bun.lock"), "");
    const result = runDoctor(root, { bun: true });
    assert.equal(result.status, 1, result.stderr);
    // Two problems: the leftover itself, and the knip that is not installed.
    const fixes = result.stderr.split("\n").filter((line) => line.startsWith("    fix: "));
    assert.deepEqual(fixes, Array(2).fill(`    fix: rm -f bun.lock && ${command}`));
  }
});

test("the doctor ignores a leftover Bun lockfile on a machine without Bun", (t) => {
  const root = makeRepo(t, { trust: true });
  writeFileSync(join(root, "bun.lock"), "");
  const result = runDoctor(root, { bun: false });
  assert.equal(result.status, 1, result.stderr);
  const fixes = result.stderr.split("\n").filter((line) => line.startsWith("    fix: "));
  assert.deepEqual(fixes, ["    fix: npm ci"]);
});

test("the doctor puts npm ci after the removal of a stray Bun lockfile on a branch that changes package-lock.json", (t) => {
  const root = makeRepo(t);
  commitFile(root, "package-lock.json", lockBumped, "bump a dependency");
  writeFileSync(join(root, "bun.lock"), "");
  const result = runDoctor(root, { bun: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\n {4}fix: rm -f bun\.lock && npm ci\n/);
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

// README, the ship-pr skill and workspaces.md each state the rule the doctor follows: what makes a
// branch install with npm ci (the same words in all three, so one pin covers them), and the command
// that removes a leftover Bun lockfile.
const INSTALL_RULE =
  "changes `package-lock.json` or the `trustedDependencies` or `allowScripts` list in the root `package.json`";
for (const file of [
  "README.md",
  ".claude/skills/gogocash-ship-pr/SKILL.md",
  "knowledge/platform/workspaces.md",
]) {
  test(`${file} states the install rule agent-doctor follows`, () => {
    const text = readFileSync(resolve(repoRoot, file), "utf8").replace(/\s+/g, " ");
    assert.ok(text.includes(INSTALL_RULE), `${file} does not name what makes a branch install with npm ci`);
    assert.ok(
      text.includes("rm -f bun.lock bun.lockb"),
      `${file} does not give the command that removes a leftover Bun lockfile`,
    );
  });
}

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
