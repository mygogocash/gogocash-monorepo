import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { collectStage2ExitMetrics } from "./stage2-exit-check.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

test("collectStage2ExitMetrics returns structured Stage 2 readiness counts", () => {
  const report = collectStage2ExitMetrics({ repoRoot: REPO_ROOT });
  assert.equal(typeof report.sqlMigrations.count, "number");
  assert.ok(report.sqlMigrations.count >= 60);

  assert.equal(typeof report.expirySweep.inventoryExpiryIndexCount, "number");
  assert.equal(typeof report.expirySweep.pgExpiryRuleCount, "number");
  assert.ok(report.expirySweep.inventoryExpiryIndexCount >= 30);
  assert.ok(report.expirySweep.pgExpiryRuleCount >= 6);

  assert.equal(typeof report.lintModelInjection.ok, "boolean");
  assert.equal(typeof report.lintModelInjection.exceptionsCount, "number");

  assert.equal(typeof report.mongoSessionOf.totalCalls, "number");
  assert.equal(typeof report.mongoSessionOf.founderLockedCalls, "number");
  assert.equal(typeof report.mongoSessionOf.nonLockedCalls, "number");
  assert.ok(report.mongoSessionOf.founderLockedCalls > 0);
  assert.ok(report.mongoSessionOf.nonLockedCalls > 0);
  assert.equal(
    report.mongoSessionOf.totalCalls,
    report.mongoSessionOf.founderLockedCalls +
      report.mongoSessionOf.nonLockedCalls,
  );

  assert.equal(typeof report.specs.testPgSpecCount, "number");
  assert.equal(typeof report.specs.recordedMongoSpecCount, "number");
  assert.equal(typeof report.specs.recordedPostgresSpecCount, "number");
  assert.ok(report.specs.testPgSpecCount >= 10);
});

test("stage2-exit-check CLI supports --json and human-readable output", () => {
  const jsonOut = execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts", "stage2-exit-check.mjs"), "--json"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const parsed = JSON.parse(jsonOut);
  assert.ok(parsed.sqlMigrations);
  assert.ok(parsed.expirySweep);
  assert.ok(parsed.lintModelInjection);
  assert.ok(parsed.mongoSessionOf);
  assert.ok(parsed.specs);

  const textOut = execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts", "stage2-exit-check.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.match(textOut, /Stage 2 Exit Check/);
  assert.match(textOut, /SQL migrations:/);
  assert.match(textOut, /PG_EXPIRY_RULES:/);
  assert.match(textOut, /mongoSessionOf\(/);
});
