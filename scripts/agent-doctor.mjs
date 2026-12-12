#!/usr/bin/env node
/**
 * agent-doctor — report stale agent tooling before hooks mis-fail.
 *
 * WHY. Cloud snapshots install deps once (`cloud-install.sh`). When
 * package-lock.json moves (knip 6.41, expo 58, …) but node_modules stays on the
 * snapshot, `npm exec -- knip` in pre-push fails for the wrong reason and agents
 * push with `--no-verify`. This script names the drift and prints one fix per
 * problem (`npm ci`, or `bun install` when Bun is on PATH and package-lock.json and the install
 * script lists in package.json match the merge base with origin/main, with a stray bun.lock
 * removed first; install gitleaks, switch Node).
 *
 * Exit 0 clean, 1 drift / missing tool, 2 usage error.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

export const LOCK_HASH_STAMP = "node_modules/.lock-hash";
export const WATCHED_PACKAGES = Object.freeze(["knip", "turbo", "expo"]);
const GITLEAKS_PIN = "8.30.1";

const repoRootFromHere = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function sha256Hex(content) {
  return createHash("sha256").update(content).digest("hex");
}

export function needsNpmCi(lockHash, stampHash) {
  return !stampHash || stampHash !== lockHash;
}

export function lockfilePackageVersion(lockfile, packageName) {
  const entry = lockfile?.packages?.[`node_modules/${packageName}`];
  return entry?.version ?? null;
}

/**
 * Compare a Node version string (with or without leading `v`) against an
 * engines.node range. Only the common `>=N` / `>N` / `N` forms used in this
 * repo are supported — anything else is treated as a soft pass.
 */
function nodeSatisfiesEngines(nodeVersion, enginesNode) {
  if (!enginesNode || typeof enginesNode !== "string") return true;
  const match = enginesNode.trim().match(/^(>=|>|=)?\s*v?(\d+)(?:\.\d+)*$/);
  if (!match) return true;
  const op = match[1] || ">=";
  const requiredMajor = Number(match[2]);
  const actualMajor = Number(
    String(nodeVersion)
      .replace(/^v/i, "")
      .split(".")[0],
  );
  if (!Number.isFinite(actualMajor) || !Number.isFinite(requiredMajor)) {
    return true;
  }
  if (op === ">") return actualMajor > requiredMajor;
  if (op === "=") return actualMajor === requiredMajor;
  return actualMajor >= requiredMajor;
}

/**
 * The command that makes node_modules match package-lock.json. Local checkouts install with
 * Bun (stage 1 of the Bun adoption; bunfig.toml rebuilds Bun's lock from package-lock.json on
 * every run), with two exceptions that keep `npm ci`:
 *
 * - A machine without Bun, such as a Cursor cloud VM.
 * - Install inputs that are not known to be the ones at the merge base with origin/main. Bun runs
 *   the install scripts of a package in trustedDependencies at whatever version the lockfile
 *   names, while npm's allowScripts approves exact versions, and the hygiene check that compares
 *   the two lists runs at pre-push and in CI, after an install. A branch that changes
 *   package-lock.json can name a version nobody approved, and a branch that changes either list
 *   changes what Bun may run, so both are installed with npm ci, and so is a checkout where the
 *   comparison cannot be made (see installInputsMatchMergeBase).
 *
 * `installInputsMatchBase` has to be exactly `true` for Bun: anything else, including no answer,
 * counts as "not known to match".
 *
 * A Bun that finds a bun.lock or bun.lockb reads it instead of package-lock.json. So on a machine
 * with Bun, a leftover file puts `rm -f <the leftover files> &&` in front of whichever command is
 * named, and every fix a run prints is built here, so none of them lacks it. `-f` because several
 * problems print the same fix, and the second copy has to run after the first one removed the
 * files. Nothing reads those files on a machine without Bun, so nothing goes in front there.
 */
export function installFix(bunOnPath, installInputsMatchBase = false, bunLockfiles = []) {
  const command = bunOnPath && installInputsMatchBase === true ? "bun install" : "npm ci";
  return bunOnPath && bunLockfiles.length > 0
    ? `rm -f ${bunLockfiles.join(" ")} && ${command}`
    : command;
}

// What decides which install scripts run, besides package-lock.json: Bun reads trustedDependencies
// (package names) and npm reads allowScripts (exact versions), both in the root package.json.
export const TRUST_LISTS = Object.freeze(["trustedDependencies", "allowScripts"]);

/**
 * True when what an install would put on disk and let run is the same as at the merge base of HEAD
 * and origin/main: package-lock.json, and the TRUST_LISTS in the root package.json. These are the
 * working-tree files, so an uncommitted edit counts. False when any of them differs (a list is
 * compared as written, so an entry that only moved counts too: the answer has to be safe, and a
 * needless npm ci costs nothing), and false whenever that cannot be told: no origin/main, no merge
 * base (a shallow clone), a merge base without package-lock.json or package.json, a package.json
 * that is not JSON, git missing, or `root` not a repository. The caller then names npm ci.
 *
 * Git runs without the GIT_* variables a hook sets, so the answer is about `root` itself, and
 * without optional locks, so a read-only check never writes to the repository.
 */
export function installInputsMatchMergeBase(root) {
  const git = (...args) =>
    execFileSync("git", ["--no-optional-locks", "-C", root, ...args], {
      encoding: "utf8",
      env: scrubGitEnv(),
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
  try {
    const base = git("merge-base", "HEAD", "origin/main").trim();
    if (!base) return false;
    // An untracked package-lock.json would not show in git diff, so the base must have the file.
    git("cat-file", "-e", `${base}:package-lock.json`);
    // Exit 0 when the same. A difference exits 1, which throws like any error, and means false.
    git("diff", "--quiet", "--no-ext-diff", base, "--", "package-lock.json");
    const atBase = JSON.parse(git("show", `${base}:package.json`));
    const here = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    // A list that is absent counts as null on both sides.
    return TRUST_LISTS.every(
      (name) => JSON.stringify(atBase[name] ?? null) === JSON.stringify(here[name] ?? null),
    );
  } catch {
    return false;
  }
}

// Bun's own lockfiles. bunfig.toml never writes one, and a Bun that finds one reads it INSTEAD
// of package-lock.json (it migrates package-lock.json only when none exists), so a leftover
// keeps installing the versions it was written for after package-lock.json has moved on.
export const BUN_LOCKFILES = Object.freeze(["bun.lock", "bun.lockb"]);

/**
 * @returns {{ id: string, message: string, fix: string }[]}
 */
export function diagnose({
  nodeVersion,
  enginesNode,
  lockfile,
  installed,
  gitleaksOnPath,
  bunOnPath = false,
  bunLockfiles = [],
  installInputsMatchBase = false,
}) {
  const problems = [];
  const installCommand = installFix(bunOnPath, installInputsMatchBase, bunLockfiles);

  if (bunOnPath && bunLockfiles.length > 0) {
    problems.push({
      id: "bun-lockfile",
      message: `${bunLockfiles.join(" and ")} exists, so Bun installs from it and not from package-lock.json.`,
      fix: installCommand,
    });
  }

  if (!nodeSatisfiesEngines(nodeVersion, enginesNode)) {
    problems.push({
      id: "node",
      message: `Node ${nodeVersion} does not satisfy engines.node "${enginesNode}".`,
      fix: `Use the repo Node from .nvmrc (engines require ${enginesNode}). Example: nvm use`,
    });
  }

  for (const name of WATCHED_PACKAGES) {
    const expected = lockfilePackageVersion(lockfile, name);
    if (!expected) continue;
    const actual = installed?.[name] ?? null;
    if (actual !== expected) {
      problems.push({
        id: name,
        message:
          actual == null
            ? `${name} is missing from node_modules (lockfile pins ${expected}).`
            : `${name} is ${actual} but package-lock.json pins ${expected}.`,
        fix: installCommand,
      });
    }
  }

  if (!gitleaksOnPath) {
    problems.push({
      id: "gitleaks",
      message: "gitleaks is not on PATH (pre-commit hard-fails without it).",
      fix: `Re-run .cursor/cloud-install.sh (pins gitleaks ${GITLEAKS_PIN}), or install gitleaks ${GITLEAKS_PIN} onto PATH`,
    });
  }

  return problems;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readInstalledVersion(root, packageName) {
  const pkgPath = resolve(root, "node_modules", packageName, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    return readJson(pkgPath).version ?? null;
  } catch {
    return null;
  }
}

function gitleaksPresent() {
  try {
    execFileSync("gitleaks", ["version"], {
      stdio: "ignore",
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

function bunPresent() {
  try {
    execFileSync("bun", ["--version"], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function readLockfileHash(root = repoRootFromHere) {
  const lockPath = resolve(root, "package-lock.json");
  return sha256Hex(readFileSync(lockPath));
}

function readStampHash(root = repoRootFromHere) {
  const stampPath = resolve(root, LOCK_HASH_STAMP);
  if (!existsSync(stampPath)) return null;
  return readFileSync(stampPath, "utf8").trim() || null;
}

function writeLockfileStamp(root = repoRootFromHere, hash = readLockfileHash(root)) {
  const stampPath = resolve(root, LOCK_HASH_STAMP);
  mkdirSync(dirname(stampPath), { recursive: true });
  writeFileSync(stampPath, `${hash}\n`, "utf8");
  return hash;
}

function collectLiveDiagnosis(root = repoRootFromHere) {
  const lockfile = readJson(resolve(root, "package-lock.json"));
  const manifest = readJson(resolve(root, "package.json"));
  const installed = Object.fromEntries(
    WATCHED_PACKAGES.map((name) => [name, readInstalledVersion(root, name)]),
  );
  const bunOnPath = bunPresent();
  return diagnose({
    nodeVersion: process.version,
    enginesNode: manifest.engines?.node ?? null,
    lockfile,
    installed,
    gitleaksOnPath: gitleaksPresent(),
    bunOnPath,
    bunLockfiles: BUN_LOCKFILES.filter((name) => existsSync(resolve(root, name))),
    // Only a machine with Bun can be offered bun install, so only there is the git call worth it.
    installInputsMatchBase: bunOnPath && installInputsMatchMergeBase(root),
  });
}

function printProblems(problems) {
  process.stderr.write("[agent-doctor] tooling is out of sync with the lockfile:\n");
  for (const problem of problems) {
    process.stderr.write(`  • ${problem.message}\n`);
    process.stderr.write(`    fix: ${problem.fix}\n`);
  }
  process.stderr.write(
    "[agent-doctor] Fix the items above, then re-run the gate (do not use --no-verify).\n",
  );
}

function main(argv = process.argv.slice(2), root = repoRootFromHere) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/agent-doctor.mjs [--check | --ensure-lockfile | --write-stamp]\n",
    );
    return 0;
  }

  if (argv.includes("--write-stamp")) {
    const hash = writeLockfileStamp(root);
    process.stdout.write(`[agent-doctor] wrote ${LOCK_HASH_STAMP} (${hash.slice(0, 12)}…)\n`);
    return 0;
  }

  if (argv.includes("--ensure-lockfile")) {
    const lockHash = readLockfileHash(root);
    const stamp = readStampHash(root);
    if (!needsNpmCi(lockHash, stamp)) {
      process.stdout.write("[agent-doctor] lockfile stamp matches — skip npm ci\n");
      return 0;
    }
    process.stdout.write(
      "[agent-doctor] package-lock.json differs from node_modules/.lock-hash — run npm ci\n",
    );
    return 1;
  }

  // Default / --check: version + gitleaks doctor.
  const problems = collectLiveDiagnosis(root);
  if (problems.length === 0) {
    process.stdout.write("[agent-doctor] ok — knip/turbo/expo, Node, and gitleaks match\n");
    return 0;
  }
  printProblems(problems);
  return 1;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = main();
}
