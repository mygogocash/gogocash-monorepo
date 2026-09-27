#!/usr/bin/env node
/**
 * Postinstall patch: @sentry/react-native 7.11.x imports a header that
 * react-native 0.88 no longer ships.
 *
 * `ios/RNSentryReplay.mm` line 5 is `#import "React/RCTTextView.h"`. The header
 * is gone from react-native 0.88, so every iOS compile of the RNSentry pod
 * fails with "file not found". The import is dead: the file's only other
 * reference is the string class name `@"RCTTextView"` used for replay masking,
 * which needs no header. This script wraps the import in
 * `#if __has_include("React/RCTTextView.h")` … `#endif`, so it is a no-op when
 * the header is missing and keeps the original behaviour if it ever returns.
 *
 * Owner decision 2026-09-27: patch the dead import instead of upgrading Sentry
 * now. The repository does not use patch-package, so this is a plain script,
 * run from the mobile workspace `postinstall` (npm runs workspace lifecycle
 * scripts on a root `npm ci`, which is what EAS Build and CI do).
 *
 * Exit codes: 0 for every skip (package not installed, version outside the
 * known-broken range, file or import absent, already guarded). Non-zero only
 * when the version matches, the file exists, and the edit could not be
 * applied, so a broken iOS build shows up at install time rather than minutes
 * into pod compilation.
 *
 * Usage: node scripts/patch-sentry-react-native.mjs [--app-dir <apps/app path>]
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TAG = "[patch-sentry-react-native]";
const PACKAGE_NAME = "@sentry/react-native";
const TARGET_RELATIVE = "ios/RNSentryReplay.mm";

/**
 * Versions known to carry the dead import. Widen by adding an entry such as
 * "7.12.x" once a release is confirmed broken; drop this script once a release
 * outside these ranges builds on the installed react-native.
 */
export const KNOWN_BROKEN_RANGES = ["7.11.x"];

const DEAD_IMPORT_LINE = '#import "React/RCTTextView.h"';
const GUARD_OPEN_LINE = '#if __has_include("React/RCTTextView.h")';
const GUARD_CLOSE_LINE = "#endif";

const ANY_TEXTVIEW_IMPORT = /^\s*#\s*(?:import|include)\s*[<"][^<>"]*RCTTextView\.h[>"]/;
const HAS_INCLUDE_GUARD = /^\s*#\s*if\s+__has_include\s*\(\s*[<"][^<>"]*RCTTextView\.h[>"]\s*\)\s*$/;
const GUARD_END = /^\s*#\s*(?:endif|else)\b/;

function rangeToRegExp(range) {
  const parts = range.split(".");
  while (parts.length < 3) parts.push("x");
  const body = parts.map((part) => (part === "x" ? "\\d+" : part.replace(/\D/g, ""))).join("\\.");
  return new RegExp(`^${body}$`);
}

export function isKnownBrokenVersion(version, ranges = KNOWN_BROKEN_RANGES) {
  if (typeof version !== "string") return false;
  return ranges.some((range) => rangeToRegExp(range).test(version));
}

/**
 * Pure transform. Returns { status, source, count } where status is one of:
 * "patched" (unguarded exact import wrapped), "already-guarded", "absent"
 * (no RCTTextView.h import at all), or "unrecognized" (an unguarded import in a
 * shape this script does not rewrite; source is returned unchanged).
 */
export function guardDeadImport(source) {
  const lines = source.split("\n");
  const stripCr = (line) => line.replace(/\r$/, "");
  const isGuarded = (index) =>
    index > 0 &&
    index < lines.length - 1 &&
    HAS_INCLUDE_GUARD.test(stripCr(lines[index - 1])) &&
    GUARD_END.test(stripCr(lines[index + 1]));

  const unguardedExact = [];
  let unguardedOther = 0;
  let guarded = 0;
  lines.forEach((line, index) => {
    const bare = stripCr(line);
    if (!ANY_TEXTVIEW_IMPORT.test(bare)) return;
    if (isGuarded(index)) guarded += 1;
    else if (bare.trim() === DEAD_IMPORT_LINE) unguardedExact.push(index);
    else unguardedOther += 1;
  });

  if (unguardedOther > 0) return { status: "unrecognized", source, count: unguardedOther };
  if (unguardedExact.length === 0) {
    return { status: guarded > 0 ? "already-guarded" : "absent", source, count: guarded };
  }

  const out = [];
  lines.forEach((line, index) => {
    if (unguardedExact.includes(index)) {
      const cr = line.endsWith("\r") ? "\r" : "";
      out.push(`${GUARD_OPEN_LINE}${cr}`, line, `${GUARD_CLOSE_LINE}${cr}`);
    } else {
      out.push(line);
    }
  });
  return { status: "patched", source: out.join("\n"), count: unguardedExact.length };
}

function writeFileAtomic(target, contents) {
  const mode = fs.statSync(target).mode;
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(temp, contents, { mode });
    fs.renameSync(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function resolvePackageJson(appDir) {
  const requireFromApp = createRequire(path.join(appDir, "package.json"));
  try {
    return requireFromApp.resolve(`${PACKAGE_NAME}/package.json`);
  } catch (error) {
    if (error?.code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/** Runs the patch against the @sentry/react-native that `appDir` resolves. */
export function patchSentryReactNative({ appDir, ranges = KNOWN_BROKEN_RANGES } = {}) {
  const ok = (message) => ({ exitCode: 0, message: `${TAG} ${message}` });
  const fail = (message) => ({ exitCode: 1, message: `${TAG} ${message}` });
  const rangeLabel = ranges.join(", ");

  let pkgJsonPath;
  let version;
  try {
    pkgJsonPath = resolvePackageJson(appDir);
    if (!pkgJsonPath) return ok(`${PACKAGE_NAME} is not installed for ${appDir}; nothing to patch`);
    version = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")).version;
  } catch (error) {
    return ok(`could not read the installed ${PACKAGE_NAME} version (${error.message}); skipped`);
  }

  if (!isKnownBrokenVersion(version, ranges)) {
    return ok(
      `${PACKAGE_NAME} ${version} is outside the known-broken range (${rangeLabel}); ` +
        "patch no longer needed, nothing changed. Remove apps/app/scripts/patch-sentry-react-native.mjs " +
        "once iOS builds pass without it",
    );
  }

  const target = path.join(path.dirname(pkgJsonPath), TARGET_RELATIVE);
  const label = `${PACKAGE_NAME} ${version}: ${TARGET_RELATIVE}`;
  if (!fs.existsSync(target)) return ok(`${label} not found; nothing to patch`);

  try {
    const result = guardDeadImport(fs.readFileSync(target, "utf8"));
    switch (result.status) {
      case "already-guarded":
        return ok(`${label} already guarded; nothing to do`);
      case "absent":
        return ok(`${label} has no RCTTextView.h import; nothing to patch`);
      case "unrecognized":
        return fail(
          `${label} imports RCTTextView.h in a shape this script does not rewrite; ` +
            "react-native 0.88 iOS builds will fail. Update the script or upgrade Sentry",
        );
      default: {
        writeFileAtomic(target, result.source);
        const check = guardDeadImport(fs.readFileSync(target, "utf8"));
        if (check.status !== "already-guarded") {
          return fail(`${label} was rewritten but the guard did not verify (${check.status})`);
        }
        return ok(
          `${label} guarded the dead ${DEAD_IMPORT_LINE} with __has_include ` +
            "(react-native 0.88 no longer ships that header)",
        );
      }
    }
  } catch (error) {
    return fail(`${label} could not be patched: ${error.message}`);
  }
}

function parseAppDir(argv) {
  const flag = argv.indexOf("--app-dir");
  if (flag >= 0 && argv[flag + 1]) return path.resolve(argv[flag + 1]);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

function isMainModule() {
  // Compare realpaths: a symlinked checkout (macOS /tmp -> /private/tmp, linked
  // worktrees) makes argv[1] differ from import.meta.url, and a naive compare
  // would turn the postinstall into a silent no-op.
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const { exitCode, message } = patchSentryReactNative({ appDir: parseAppDir(process.argv.slice(2)) });
  (exitCode === 0 ? console.log : console.error)(message);
  process.exitCode = exitCode;
}
