// agent-doctor — lockfile / tooling drift detection (Sprint W44 D1 / GOG-29).
//
// Agents skip hooks when knip/expo are stale vs package-lock.json. These tests
// pin the detection logic with fake lockfiles and installed versions — no
// network, no real npm ci.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  BUN_LOCKFILES,
  LOCK_HASH_STAMP,
  WATCHED_PACKAGES,
  diagnose,
  installFix,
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

test("diagnose names bun install as the fix when Bun is on PATH", () => {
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
  });
  assert.deepEqual(problems.map((p) => p.id).sort(), ["knip", "turbo"]);
  for (const problem of problems) assert.equal(problem.fix, "bun install");
});

test("installFix keeps npm ci for a machine without Bun, such as a Cursor cloud VM", () => {
  assert.equal(installFix(false), "npm ci");
  assert.equal(installFix(true), "bun install");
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
