// Contract for scripts/pr-size.mjs (throughput plan item 6 / D6).
//
// Advisory PR-size report: count changed LOC excluding lockfiles and generated
// paths, warn above ~400, flag above 1,000. Never fails the gate — exit 0 on
// size findings. Depot CI for stacked (non-main) bases stays founder-only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";
import {
  WARN_LINES,
  FLAG_LINES,
  classifyPath,
  parseNumstat,
  summarizeDiff,
  formatReport,
  EXCLUDE_REASON,
} from "./pr-size.mjs";

const script = fileURLToPath(new URL("./pr-size.mjs", import.meta.url));

function git(args, options = {}) {
  return spawnSync(
    "git",
    args,
    { ...options, env: scrubGitEnv() },
  );
}

test("thresholds > warn at 400 and flag at 1000", () => {
  assert.equal(WARN_LINES, 400);
  assert.equal(FLAG_LINES, 1000);
  assert.ok(FLAG_LINES > WARN_LINES);
});

test("classifyPath > counts ordinary source", () => {
  assert.equal(classifyPath("apps/api/src/wallet/wallet.service.ts"), null);
  assert.equal(classifyPath("scripts/pr-size.mjs"), null);
  assert.equal(classifyPath("knowledge/delivery/stacked-prs.md"), null);
});

test("classifyPath > excludes lockfiles", () => {
  assert.equal(classifyPath("package-lock.json"), EXCLUDE_REASON.lockfile);
  assert.equal(classifyPath("apps/app/package-lock.json"), EXCLUDE_REASON.lockfile);
  assert.equal(classifyPath("yarn.lock"), EXCLUDE_REASON.lockfile);
  assert.equal(classifyPath("pnpm-lock.yaml"), EXCLUDE_REASON.lockfile);
  assert.equal(classifyPath("Cargo.lock"), EXCLUDE_REASON.lockfile);
});

test("classifyPath > excludes generated and vendored noise", () => {
  assert.equal(classifyPath("apps/admin/.next/server/app.js"), EXCLUDE_REASON.generated);
  assert.equal(classifyPath("dist/index.js"), EXCLUDE_REASON.generated);
  assert.equal(classifyPath("coverage/lcov.info"), EXCLUDE_REASON.generated);
  assert.equal(classifyPath("apps/app/ios/Pods/SomeLib/file.m"), EXCLUDE_REASON.generated);
  assert.equal(
    classifyPath("apps/api/src/generated/openapi.ts"),
    EXCLUDE_REASON.generated,
  );
  assert.equal(
    classifyPath("packages/contracts/src/foo.generated.ts"),
    EXCLUDE_REASON.generated,
  );
  assert.equal(classifyPath("vendor/lib/index.js"), EXCLUDE_REASON.generated);
});

test("parseNumstat > sums added and deleted; skips binary markers", () => {
  const rows = parseNumstat(
    [
      "10\t2\tapps/api/src/a.ts",
      "0\t5\tscripts/b.mjs",
      "-\t-\tapps/app/assets/logo.png",
      "100\t0\tpackage-lock.json",
      "",
    ].join("\n"),
  );
  assert.deepEqual(rows, [
    { added: 10, deleted: 2, path: "apps/api/src/a.ts" },
    { added: 0, deleted: 5, path: "scripts/b.mjs" },
    { added: 100, deleted: 0, path: "package-lock.json" },
  ]);
});

test("summarizeDiff > excludes lockfiles/generated from counted lines", () => {
  const summary = summarizeDiff([
    { added: 50, deleted: 10, path: "apps/api/src/a.ts" },
    { added: 2000, deleted: 0, path: "package-lock.json" },
    { added: 300, deleted: 0, path: "dist/bundle.js" },
    { added: 20, deleted: 5, path: "scripts/pr-size.mjs" },
  ]);
  assert.equal(summary.countedLines, 85);
  assert.equal(summary.rawLines, 2385);
  assert.equal(summary.excludedLines, 2300);
  assert.equal(summary.level, "ok");
  assert.equal(summary.filesCounted, 2);
  assert.equal(summary.filesExcluded, 2);
});

test("summarizeDiff > warns at 400 counted lines and flags at 1000", () => {
  const warn = summarizeDiff([
    { added: 350, deleted: 50, path: "apps/admin/src/page.tsx" },
    { added: 500, deleted: 0, path: "package-lock.json" },
  ]);
  assert.equal(warn.countedLines, 400);
  assert.equal(warn.level, "warn");

  const overWarn = summarizeDiff([
    { added: 401, deleted: 0, path: "apps/admin/src/page.tsx" },
  ]);
  assert.equal(overWarn.level, "warn");

  const flag = summarizeDiff([
    { added: 900, deleted: 100, path: "apps/api/src/big.ts" },
  ]);
  assert.equal(flag.countedLines, 1000);
  assert.equal(flag.level, "flag");

  const overFlag = summarizeDiff([
    { added: 1001, deleted: 0, path: "apps/api/src/big.ts" },
  ]);
  assert.equal(overFlag.level, "flag");
});

test("formatReport > is advisory and names thresholds", () => {
  const report = formatReport(
    summarizeDiff([{ added: 450, deleted: 0, path: "scripts/x.mjs" }]),
  );
  assert.match(report, /advisory/i);
  assert.match(report, /450/);
  assert.match(report, /warn/i);
  assert.ok(
    report.includes(String(WARN_LINES)),
    `report must mention warn threshold ${WARN_LINES}`,
  );
  assert.doesNotMatch(report, /\bblocking\b/i);
});

test("cli > exits 0 even when counted lines exceed the flag threshold", () => {
  const root = mkdtempSync(join(tmpdir(), "pr-size-"));
  try {
    git( ["-c", "init.defaultBranch=main", "init", "--quiet", root], {
      encoding: "utf8",
    });
    git(
      ["-C", root, "config", "user.email", "pr-size@test.local"],
      { encoding: "utf8" },
    );
    git(
      ["-C", root, "config", "user.name", "pr-size"],
      { encoding: "utf8" },
    );
    mkdirSync(join(root, "apps/api/src"), { recursive: true });
    writeFileSync(join(root, "apps/api/src/a.ts"), "export const a = 1;\n");
    git( ["-C", root, "add", "."], { encoding: "utf8" });
    git(
      ["-C", root, "commit", "-m", "base", "--quiet"],
      { encoding: "utf8" },
    );
    const big = `${"x".repeat(80)}\n`.repeat(1100);
    writeFileSync(join(root, "apps/api/src/a.ts"), big);
    writeFileSync(
      join(root, "package-lock.json"),
      `${"y".repeat(80)}\n`.repeat(2000),
    );
    git( ["-C", root, "add", "."], { encoding: "utf8" });
    git(
      ["-C", root, "commit", "-m", "huge", "--quiet"],
      { encoding: "utf8" },
    );

    const result = spawnSync(
      process.execPath,
      [script, "--base", "HEAD~1", "--head", "HEAD"],
      { cwd: root, encoding: "utf8", env: scrubGitEnv() },
    );

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /advisory/i);
    assert.match(result.stdout, /flag/i);
    // Lockfile churn must not drive the counted total.
    assert.match(result.stdout, /excluded/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
