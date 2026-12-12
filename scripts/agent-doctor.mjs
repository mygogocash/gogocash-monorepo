#!/usr/bin/env node
/**
 * agent-doctor — report stale agent tooling before hooks mis-fail.
 *
 * WHY. Cloud snapshots install deps once (`cloud-install.sh`). When
 * package-lock.json moves (knip 6.41, expo 58, …) but node_modules stays on the
 * snapshot, `npm exec -- knip` in pre-push fails for the wrong reason and agents
 * push with `--no-verify`. This script names the drift and prints one fix per
 * problem (`npm ci`, or `bun install` when Bun is on PATH and package-lock.json matches the
 * merge base with origin/main; remove a stray bun.lock, install gitleaks, switch Node).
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
 * - A lockfile that is not known to be the one at the merge base with origin/main. Bun runs the
 *   install scripts of a package in trustedDependencies at whatever version the lockfile names,
 *   while npm's allowScripts approves exact versions, and the hygiene check that compares the
 *   two runs at pre-push and in CI, after an install. A branch that changes package-lock.json
 *   can name a version nobody approved, so it is installed with npm ci, and so is a checkout
 *   where the comparison cannot be made (see lockfileMatchesMergeBase).
 *
 * `lockfileMatchesBase` has to be exactly `true` for Bun: anything else, including no answer,
 * counts as "not known to match".
 */
export function installFix(bunOnPath, lockfileMatchesBase = false) {
  return bunOnPath && lockfileMatchesBase === true ? "bun install" : "npm ci";
}

/**
 * True when the package-lock.json in `root` (the working-tree file, so an uncommitted edit
 * counts) is identical to the one at the merge base of HEAD and origin/main: the checkout has
 * not changed what an install would put on disk. False when it differs, and false whenever that
 * cannot be told: no origin/main, no merge base (a shallow clone), a merge base without the
 * file, git missing, or `root` not a repository. The caller then names npm ci.
 *
 * Git runs without the GIT_* variables a hook sets, so the answer is about `root` itself, and
 * without optional locks, so a read-only check never writes to the repository.
 */
export function lockfileMatchesMergeBase(root) {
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
    return true;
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
  lockfileMatchesBase = false,
}) {
  const problems = [];
  const installCommand = installFix(bunOnPath, lockfileMatchesBase);

  if (bunOnPath && bunLockfiles.length > 0) {
    problems.push({
      id: "bun-lockfile",
      message: `${bunLockfiles.join(" and ")} exists, so Bun installs from it and not from package-lock.json.`,
      fix: `rm ${bunLockfiles.join(" ")} && ${installCommand}`,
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
    lockfileMatchesBase: bunOnPath && lockfileMatchesMergeBase(root),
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
