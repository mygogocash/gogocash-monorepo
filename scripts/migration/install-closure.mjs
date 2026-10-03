#!/usr/bin/env node
/**
 * install-closure — prove node_modules holds exactly what package-lock.json
 * selects for a workspace install (#3022).
 *
 *   node scripts/migration/install-closure.mjs --workspace <name> [--workspace <name> ...]
 *
 * Run it right after `npm ci --ignore-scripts --omit=dev --workspace <name>
 * ...` with the same --workspace names. It reads package-lock.json, the
 * optional .npmrc (only legacy-peer-deps and min-release-age are accepted;
 * any other key is refused, since it could change npm's selection) and
 * node_modules/.package-lock.json from the repository root, computes the set
 * npm installs for those workspaces on this runner's os, cpu and libc
 * (lib/install-closure.mjs), and compares names, locations, versions and
 * workspace links. It also fails when any package on the deny-list
 * (DENIED_PACKAGES: the database emulator and the TypeScript and test
 * toolchains) is expected or installed, by its folder name or, for an npm
 * alias, by the real package name the lockfiles record, and when any
 * installed package declares an install script, even though the install ran
 * with --ignore-scripts.
 *
 * Output names only packages: paths, versions, real package names and link
 * locations from the lockfiles, never a resolved URL, an integrity hash or
 * anything else an entry holds.
 *
 * Exit 0 the installed set matches (one line on stdout), 1 it does not
 * (one ::error:: line on stderr listing paths@versions per category), 2 a
 * usage error or an input this check refuses (a code on stderr).
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  InstallClosureError,
  compareClosure,
  computeInstallClosure,
  currentPlatform,
  readInstalled,
  readNpmConfig,
} from "./lib/install-closure.mjs";

const USAGE = "usage: install-closure.mjs --workspace <name> [--workspace <name> ...]\n";

function parseArgs(argv) {
  const workspaces = [];
  for (let index = 0; index < argv.length; index += 2) {
    const value = argv[index + 1];
    if (argv[index] !== "--workspace" || typeof value !== "string" || value === "" || value.startsWith("--")) {
      return null;
    }
    workspaces.push(value);
  }
  return workspaces.length === 0 ? null : workspaces;
}

function readJson(path, code, label) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new InstallClosureError(code, `${label} is missing or unreadable`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new InstallClosureError(code, `${label} is not valid JSON`);
  }
}

function readOptional(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new InstallClosureError("NPMRC_UNSUPPORTED", ".npmrc is unreadable");
  }
}

/** Lockfile text kept to the characters a package path or version can hold. */
function safe(text) {
  return String(text).replace(/[^\w@/.+-]/g, "?");
}

function platformLabel(platform) {
  return [platform.os, platform.cpu, platform.libc].filter(Boolean).map(safe).join("-");
}

function mismatchLine(result, expected, installed) {
  const at = (path, version) => `${safe(path)}@${safe(version)}`;
  const versionOf = (path) => installed.packages[path] ?? expected.packages[path] ?? "link";
  // An npm alias is named by its real package as well as by its folder.
  const deniedAt = (path) => {
    const folder = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const real = installed.names?.[path] ?? expected.names?.[path] ?? folder;
    return real === folder ? at(path, versionOf(path)) : `${at(path, versionOf(path))} (package ${safe(real)})`;
  };
  const groups = [];
  const add = (label, items) => {
    if (items.length > 0) groups.push(`${label} ${items.join(", ")}`);
  };
  add("extra", result.extra.map((path) => at(path, installed.packages[path])));
  add("missing", result.missing.map((path) => at(path, expected.packages[path])));
  add("drift", result.drift.map(({ path, expected: want, actual }) => `${at(path, actual)} (lockfile ${safe(want)})`));
  add("denied", result.denied.map(deniedAt));
  add("install script", result.installScripts.map((path) => at(path, installed.packages[path])));
  add("link", result.linkMismatch.map(safe));
  return `::error::install closure mismatch: ${groups.join("; ")}\n`;
}

export async function main(argv, deps = {}) {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  const workspaces = parseArgs(argv);
  if (workspaces === null) {
    stderr(USAGE);
    return 2;
  }
  const repoRoot = deps.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const platform = deps.platform ?? currentPlatform();

  let expected;
  let installed;
  try {
    const lock = readJson(join(repoRoot, "package-lock.json"), "LOCKFILE_VERSION", "package-lock.json");
    const { legacyPeerDeps } = readNpmConfig(readOptional(join(repoRoot, ".npmrc")));
    expected = computeInstallClosure(lock, { workspaces, platform, legacyPeerDeps });
    installed = readInstalled(
      readJson(
        join(repoRoot, "node_modules", ".package-lock.json"),
        "BAD_HIDDEN_LOCKFILE",
        "node_modules/.package-lock.json",
      ),
    );
  } catch (error) {
    if (error instanceof InstallClosureError) {
      stderr(`install closure: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const result = compareClosure(expected, installed);
  if (!result.ok) {
    stderr(mismatchLine(result, expected, installed));
    return 1;
  }
  const count = Object.keys(expected.packages).length;
  stdout(
    `install closure: ${count} packages match package-lock.json for ${workspaces.map(safe).join(", ")} ` +
      `on ${platformLabel(platform)} (no denied package, no install script)\n`,
  );
  return 0;
}

const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
