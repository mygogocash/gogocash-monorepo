#!/usr/bin/env node
/**
 * stage2-exit-check: read-only Stage 2 readiness report (#6424).
 *
 * Reports:
 *   1. SQL migration count (`apps/api/src/data-access/postgres/migrations/*.sql`)
 *   2. `PG_EXPIRY_RULES` coverage vs `docs/migration/mongo-feature-inventory.md`
 *   3. `lint-model-injection` status + remaining `EXCEPTIONS` count
 *   4. Non-adapter `mongoSessionOf(` count (split by founder-locked vs non-locked)
 *   5. Discovered `test:pg` spec count vs `*.recorded.mongo.spec.ts` / `*.recorded.postgres.spec.ts`
 *
 * Usage:
 *   node scripts/stage2-exit-check.mjs [--json]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { findPostgresSpecs } from "./ci/postgres-specs.mjs";
import {
  EXCEPTIONS,
  MODULES_BEHIND_THE_LAYER,
  findCalls,
  findViolations,
} from "./lint-model-injection.mjs";
import { evaluateFounderLock, loadConfig } from "./risk-tier.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function listFilesRecursive(dir, predicate) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && predicate(entry.name))
    .map((entry) => toPosix(path.join(entry.parentPath, entry.name)))
    .sort();
}

function parseInventoryExpiryRows(inventoryPath) {
  if (!existsSync(inventoryPath)) return [];
  const text = readFileSync(inventoryPath, "utf8");
  const start = text.indexOf("## Expiry indexes");
  if (start === -1) return [];
  const next = text.indexOf("\n## ", start + 1);
  const section = next === -1 ? text.slice(start) : text.slice(start, next);
  const rows = [];
  for (const line of section.split(/\r?\n/)) {
    if (!line.startsWith("| apps/")) continue;
    const cols = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cols.length >= 4) {
      rows.push({
        file: cols[0],
        declaredOn: cols[1].replaceAll("`", ""),
        field: cols[2].replaceAll("`", ""),
      });
    }
  }
  return rows;
}

export function parsePgExpiryRules(rulesPath) {
  if (!existsSync(rulesPath)) return { rules: [], exclusions: [] };
  const text = readFileSync(rulesPath, "utf8");
  const exclusionsStart = text.indexOf("export const PG_EXPIRY_EXCLUSIONS");
  const rulesText =
    exclusionsStart === -1 ? text : text.slice(0, exclusionsStart);
  const rules = [...rulesText.matchAll(/key:\s*'([^']+)'/g)].map((m) => m[1]);
  const exclusionsBlock =
    exclusionsStart === -1
      ? ""
      : (text
          .slice(exclusionsStart)
          .match(/=\s*\[([\s\S]*?)\n\]\s*(?:as\s+const)?\s*;/)?.[1] ?? "");
  const exclusions = [...exclusionsBlock.matchAll(/key:\s*'([^']+)'/g)].map(
    (m) => m[1],
  );
  return { rules, exclusions };
}

/** Collect all Stage 2 readiness metrics without modifying repo state or connecting to any DB. */
export function collectStage2ExitMetrics({ repoRoot = REPO_ROOT } = {}) {
  const apiDir = path.join(repoRoot, "apps", "api");
  const srcRoot = path.join(apiDir, "src");
  const migrationsDir = path.join(
    srcRoot,
    "data-access",
    "postgres",
    "migrations",
  );
  const sqlFiles = existsSync(migrationsDir)
    ? readdirSync(migrationsDir)
        .filter((name) => name.endsWith(".sql"))
        .sort()
    : [];

  const inventoryRows = parseInventoryExpiryRows(
    path.join(repoRoot, "docs", "migration", "mongo-feature-inventory.md"),
  );
  const { rules: pgRules, exclusions: pgExclusions } = parsePgExpiryRules(
    path.join(
      srcRoot,
      "data-access",
      "postgres",
      "expiry-sweep",
      "expiry-sweep.rules.ts",
    ),
  );

  const lintFindings = findViolations({
    srcRoot,
    modules: MODULES_BEHIND_THE_LAYER,
    exceptions: EXCEPTIONS,
  });

  const riskConfig = loadConfig();
  const allProdTs = listFilesRecursive(
    srcRoot,
    (name) =>
      name.endsWith(".ts") &&
      !name.endsWith(".spec.ts") &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".mongo.adapter.ts"),
  );
  const nonAdapterFiles = [];
  let founderLockedFiles = 0;
  let founderLockedCalls = 0;
  let nonLockedFiles = 0;
  let nonLockedCalls = 0;

  for (const absFile of allProdTs) {
    const rel = toPosix(path.relative(repoRoot, absFile));
    if (
      rel.startsWith("apps/api/src/data-access/") ||
      rel.startsWith("apps/api/src/audit/")
    ) {
      continue;
    }
    const content = readFileSync(absFile, "utf8");
    if (!content.includes("mongoSessionOf")) continue;
    const realCalls = findCalls(rel, content).filter(
      (c) => c.token === "mongoSessionOf(" || c.token === "mongoSessionOf",
    );
    if (realCalls.length === 0) continue;

    const lockDecision = evaluateFounderLock([rel], riskConfig);
    const isLocked = lockDecision.locked.length > 0;
    if (isLocked) {
      founderLockedFiles += 1;
      founderLockedCalls += realCalls.length;
    } else {
      nonLockedFiles += 1;
      nonLockedCalls += realCalls.length;
    }
    nonAdapterFiles.push({
      file: rel,
      calls: realCalls.length,
      founderLocked: isLocked,
    });
  }

  const testPgSpecs = findPostgresSpecs(apiDir);
  const recordedMongoSpecs = listFilesRecursive(srcRoot, (name) =>
    name.endsWith(".recorded.mongo.spec.ts"),
  );
  const recordedPostgresSpecs = listFilesRecursive(srcRoot, (name) =>
    name.endsWith(".recorded.postgres.spec.ts"),
  );

  return {
    sqlMigrations: {
      count: sqlFiles.length,
    },
    expirySweep: {
      inventoryExpiryIndexCount: inventoryRows.length,
      pgExpiryRuleCount: pgRules.length,
      pgExpiryExclusionCount: pgExclusions.length,
    },
    lintModelInjection: {
      ok: lintFindings.length === 0,
      violationCount: lintFindings.length,
      exceptionsCount: EXCEPTIONS.length,
      modulesCount: MODULES_BEHIND_THE_LAYER.length,
    },
    mongoSessionOf: {
      totalFiles: nonAdapterFiles.length,
      totalCalls: founderLockedCalls + nonLockedCalls,
      founderLockedFiles,
      founderLockedCalls,
      nonLockedFiles,
      nonLockedCalls,
      files: nonAdapterFiles,
    },
    specs: {
      testPgSpecCount: testPgSpecs.length,
      recordedMongoSpecCount: recordedMongoSpecs.length,
      recordedPostgresSpecCount: recordedPostgresSpecs.length,
    },
  };
}

function formatSummary(report) {
  return [
    "Stage 2 Exit Check",
    `  SQL migrations: ${report.sqlMigrations.count}`,
    `  PG_EXPIRY_RULES: ${report.expirySweep.pgExpiryRuleCount} rules (+${report.expirySweep.pgExpiryExclusionCount} exclusions) vs ${report.expirySweep.inventoryExpiryIndexCount} inventory expiry-index rows`,
    `  lint-model-injection: ${report.lintModelInjection.ok ? "ok" : "FAIL"} (${report.lintModelInjection.modulesCount} modules, ${report.lintModelInjection.exceptionsCount} remaining EXCEPTIONS, ${report.lintModelInjection.violationCount} violations)`,
    `  Non-adapter mongoSessionOf(: ${report.mongoSessionOf.totalCalls} calls in ${report.mongoSessionOf.totalFiles} files (founder-locked: ${report.mongoSessionOf.founderLockedCalls} in ${report.mongoSessionOf.founderLockedFiles} files; non-locked: ${report.mongoSessionOf.nonLockedCalls} in ${report.mongoSessionOf.nonLockedFiles} files)`,
    `  Specs: test:pg=${report.specs.testPgSpecCount}, recorded.mongo=${report.specs.recordedMongoSpecCount}, recorded.postgres=${report.specs.recordedPostgresSpecCount}`,
    "",
  ].join("\n");
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/stage2-exit-check.mjs [--json]\n",
    );
    return 0;
  }
  const asJson = argv.includes("--json");
  const report = collectStage2ExitMetrics({ repoRoot: REPO_ROOT });
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatSummary(report));
  }
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
