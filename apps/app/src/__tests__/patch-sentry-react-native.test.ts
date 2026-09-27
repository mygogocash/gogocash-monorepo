import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

type PackageJson = { scripts?: Record<string, string> };

const require = createRequire(import.meta.url);
const packageJson = require("../../package.json") as PackageJson;
const scriptPath = fileURLToPath(
  new URL("../../scripts/patch-sentry-react-native.mjs", import.meta.url),
);

// @ts-ignore - The patch helper is a Node .mjs postinstall CLI, not a typed app module.
const patcher = await import("../../scripts/patch-sentry-react-native.mjs");

// Mirrors the head of @sentry/react-native 7.11.0 ios/RNSentryReplay.mm. The
// string class name on the last line is the only other RCTTextView reference
// and must survive untouched: session-replay text masking depends on it.
const BROKEN_SOURCE = [
  '#import "RNSentryReplay.h"',
  '#import "RNSentryReplayBreadcrumbConverterHelper.h"',
  '#import "RNSentryReplayQuality.h"',
  '#import "RNSentryVersion.h"',
  '#import "React/RCTTextView.h"',
  '#import "Replay/RNSentryReplayMask.h"',
  '#import "Replay/RNSentryReplayUnmask.h"',
  "#import <Sentry/PrivateSentrySDKOnly.h>",
  "",
  '        [classesToRedact addObject:@"RCTTextView"];',
  "",
].join("\n");

const GUARDED_SOURCE = [
  '#import "RNSentryReplay.h"',
  '#import "RNSentryReplayBreadcrumbConverterHelper.h"',
  '#import "RNSentryReplayQuality.h"',
  '#import "RNSentryVersion.h"',
  '#if __has_include("React/RCTTextView.h")',
  '#import "React/RCTTextView.h"',
  "#endif",
  '#import "Replay/RNSentryReplayMask.h"',
  '#import "Replay/RNSentryReplayUnmask.h"',
  "#import <Sentry/PrivateSentrySDKOnly.h>",
  "",
  '        [classesToRedact addObject:@"RCTTextView"];',
  "",
].join("\n");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A throwaway apps/app with @sentry/react-native installed in its own node_modules. */
function makeAppDir({
  version,
  source,
}: {
  version?: string;
  source?: string;
}): { appDir: string; target: string } {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "patch-sentry-rn-"));
  tempDirs.push(appDir);
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({ name: "fixture-app", private: true }),
  );
  const pkgDir = path.join(appDir, "node_modules", "@sentry", "react-native");
  const target = path.join(pkgDir, "ios", "RNSentryReplay.mm");
  if (version !== undefined) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "@sentry/react-native", version }),
    );
    if (source !== undefined) fs.writeFileSync(target, source);
  }
  return { appDir, target };
}

function runCli(appDir: string) {
  const result = spawnSync(process.execPath, [scriptPath, "--app-dir", appDir], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`.trim(),
  };
}

describe("patch-sentry-react-native postinstall", () => {
  it("runs from the mobile workspace postinstall so EAS and CI installs apply it", () => {
    expect(packageJson.scripts?.postinstall).toBe(
      "node scripts/patch-sentry-react-native.mjs",
    );
  });

  it("scopes the patch to the known-broken 7.11.x line only", () => {
    expect(patcher.isKnownBrokenVersion("7.11.0")).toBe(true);
    expect(patcher.isKnownBrokenVersion("7.11.12")).toBe(true);
    expect(patcher.isKnownBrokenVersion("7.10.2")).toBe(false);
    expect(patcher.isKnownBrokenVersion("7.12.0")).toBe(false);
    expect(patcher.isKnownBrokenVersion("8.0.0")).toBe(false);
    expect(patcher.isKnownBrokenVersion("17.11.0")).toBe(false);
    expect(patcher.isKnownBrokenVersion("7.11.0-beta.1")).toBe(false);
    expect(patcher.isKnownBrokenVersion(undefined)).toBe(false);
  });

  it("guards the dead RCTTextView import on the matching version", () => {
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: BROKEN_SOURCE });

    const { status, output } = runCli(appDir);

    expect(status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(GUARDED_SOURCE);
    expect(output.split("\n")).toHaveLength(1);
    expect(output).toMatch(/7\.11\.0/);
    expect(output).toMatch(/guarded/i);
  });

  it("is idempotent: a second run changes nothing", () => {
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: BROKEN_SOURCE });

    expect(runCli(appDir).status).toBe(0);
    const afterFirst = fs.readFileSync(target, "utf8");
    const second = runCli(appDir);

    expect(second.status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(afterFirst);
    expect(afterFirst.match(/__has_include/g)).toHaveLength(1);
    expect(second.output).toMatch(/already guarded/i);
  });

  it("skips a non-matching version and says the patch is no longer needed", () => {
    const { appDir, target } = makeAppDir({ version: "7.12.0", source: BROKEN_SOURCE });

    const { status, output } = runCli(appDir);

    expect(status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(BROKEN_SOURCE);
    expect(output).toMatch(/7\.12\.0/);
    expect(output).toMatch(/no longer needed/i);
  });

  it("leaves an already-guarded file alone", () => {
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: GUARDED_SOURCE });
    const before = fs.statSync(target).mtimeMs;

    const { status, output } = runCli(appDir);

    expect(status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(GUARDED_SOURCE);
    expect(fs.statSync(target).mtimeMs).toBe(before);
    expect(output).toMatch(/already guarded/i);
  });

  it("never fails the install when @sentry/react-native is not installed", () => {
    const { appDir } = makeAppDir({});

    const { status, output } = runCli(appDir);

    expect(status).toBe(0);
    expect(output).toMatch(/not installed/i);
  });

  it("exits 0 when the matching version no longer carries the import", () => {
    const withoutImport = BROKEN_SOURCE.replace('#import "React/RCTTextView.h"\n', "");
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: withoutImport });

    const { status } = runCli(appDir);

    expect(status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(withoutImport);
  });

  it("fails loudly when the version matches but the import has an unrecognised shape", () => {
    // Silently skipping here would hand the build back the missing-header error
    // minutes into pod compilation instead of at install time.
    const angled = BROKEN_SOURCE.replace(
      '#import "React/RCTTextView.h"',
      "#import <React/RCTTextView.h>",
    );
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: angled });

    const { status, output } = runCli(appDir);

    expect(status).not.toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(angled);
    expect(output).toMatch(/RCTTextView\.h/);
  });

  it("still runs when invoked through a symlinked path", () => {
    // macOS /tmp -> /private/tmp and symlinked worktrees make argv[1] differ
    // from the realpath in import.meta.url; a naive compare silently no-ops.
    const { appDir, target } = makeAppDir({ version: "7.11.0", source: BROKEN_SOURCE });
    const linkDir = path.join(appDir, "linked-scripts");
    fs.symlinkSync(path.dirname(scriptPath), linkDir, "dir");

    const result = spawnSync(
      process.execPath,
      [path.join(linkDir, path.basename(scriptPath)), "--app-dir", appDir],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/guarded/i);
    expect(fs.readFileSync(target, "utf8")).toBe(GUARDED_SOURCE);
  });

  it("preserves CRLF line endings when it guards the import", () => {
    const crlf = BROKEN_SOURCE.replaceAll("\n", "\r\n");

    const result = patcher.guardDeadImport(crlf);

    expect(result.status).toBe("patched");
    expect(result.source).toBe(GUARDED_SOURCE.replaceAll("\n", "\r\n"));
  });
});
