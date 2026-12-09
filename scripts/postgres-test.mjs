#!/usr/bin/env node
/**
 * Runs API specs against throwaway PostgreSQL 19 servers. With no arguments,
 * discovers *.postgres.spec.ts and *.postgres.e2e-spec.ts, plus the original
 * suites with older names. To run a subset, pass spec paths relative to apps/api.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  JEST_SETUPS,
  pickSpecs,
  summarizeJestReport,
} from "./api-jest-specs.mjs";

const MAJOR = 19;
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const legacySpecs = [
  "src/app-chrome/app-chrome.postgres.prisma.spec.ts",
  "src/data-access/postgres/postgres-pool.spec.ts",
  "src/data-access/postgres/transaction.postgres.adapter.spec.ts",
];

// These need MongoDB as well as PostgreSQL. test:pg starts no MongoDB, so they
// would skip or fail here: run them through test:mongo with POSTGRES_TEST_BIN.
// The *.parity.spec.ts files need both stores too, but discovery never takes
// them, because their names do not end in .postgres.spec.ts.
const dualStoreSpecs = new Set([
  "src/admin/discover/discover.recorded.postgres.spec.ts", // #6417 Part 1a
  "src/admin/search/search-terms.recorded.postgres.spec.ts", // #6417 Part 4b
  "src/admin/tracking-test-orders/tracking-test-orders.recorded.postgres.spec.ts", // #6417 Part 4a
  "src/app-chrome/app-chrome.recorded.postgres.spec.ts",
  "src/app-open-popup/app-open-popup.recorded.postgres.spec.ts", // #6410 Part 2a
  "src/daily-checkin/daily-checkin-claim.mutants.postgres.spec.ts",
  "src/daily-checkin/daily-checkin-claim.postgres.spec.ts",
  "src/home-layout/home-layout.recorded.postgres.spec.ts", // #6410 Part 1a
  "src/ops-alert/ops-alert-delivery.recorded.postgres.spec.ts", // #6416 Part 1a
  "src/ops-alert/partner-order-notice.recorded.postgres.spec.ts", // #6416 Part 1b
  "src/ops-alert/scheduler-health.recorded.postgres.spec.ts", // #6416 Part 1c
  "src/ops-alert/shop-orders-watch-runs.recorded.postgres.spec.ts", // #6416 Part 1d
  "src/ops-alert/untagged-order-alert-settings.recorded.postgres.spec.ts", // #6416 Part 1e
  "src/quest-provisional-score/quest-provisional-score-p7.recorded.postgres.spec.ts", // #6403 Part 7 (unmigrated operator collections)
]);

export const REPORT_DIR_VARIABLE = "POSTGRES_TEST_REPORT_DIR";

export function reportDir(env = process.env) {
  const value = String(env[REPORT_DIR_VARIABLE] ?? "").trim();
  if (value === "") return null;
  if (!path.isAbsolute(value)) {
    throw new Error(
      `refused: ${REPORT_DIR_VARIABLE}=${value}: give an absolute path`,
    );
  }
  let stats;
  try {
    stats = statSync(value);
  } catch {
    throw new Error(
      `refused: ${REPORT_DIR_VARIABLE}=${value}: no such folder; make it first`,
    );
  }
  if (!stats.isDirectory()) {
    throw new Error(`refused: ${REPORT_DIR_VARIABLE}=${value} is not a folder`);
  }
  return value;
}

export function discoverSpecs(apiDir) {
  const missingLegacySpecs = legacySpecs.filter(
    (spec) =>
      !statSync(path.join(apiDir, spec), { throwIfNoEntry: false })?.isFile(),
  );
  if (missingLegacySpecs.length) {
    throw new Error(
      `required Postgres spec missing: ${missingLegacySpecs.join(", ")}. Restore it or update the legacy spec list when moving it.`,
    );
  }

  function filesIn(folder, suffix) {
    const root = path.join(apiDir, folder);
    if (!existsSync(root)) return [];
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
      .map((entry) =>
        path.relative(apiDir, path.join(entry.parentPath, entry.name)),
      );
  }

  return {
    unit: [
      ...filesIn("src", ".postgres.spec.ts").filter(
        (spec) => !dualStoreSpecs.has(spec),
      ),
      ...legacySpecs,
    ].sort(),
    e2e: filesIn("test", ".postgres.e2e-spec.ts").sort(),
  };
}

function postgresBin() {
  if (process.env.PG18_BIN !== undefined) {
    throw new Error(
      `PG18_BIN is set, but the Postgres specs run on PostgreSQL ${MAJOR} now and take their binaries from POSTGRES_TEST_BIN: unset PG18_BIN (and set POSTGRES_TEST_BIN if the binaries are not in ~/.cache/gogocash-pg${MAJOR}/pgsql/bin)`,
    );
  }

  const bin =
    process.env.POSTGRES_TEST_BIN ||
    path.join(os.homedir(), ".cache", `gogocash-pg${MAJOR}`, "pgsql", "bin");

  for (const program of ["postgres", "initdb"]) {
    if (!existsSync(path.join(bin, program))) {
      throw new Error(
        `no PostgreSQL ${MAJOR} binaries in ${bin} (set POSTGRES_TEST_BIN, or unpack the official bundle under ~/.cache/gogocash-pg${MAJOR})`,
      );
    }
  }

  let version;
  try {
    version = execFileSync(path.join(bin, "postgres"), ["--version"], {
      encoding: "utf8",
    });
  } catch {
    throw new Error(`the PostgreSQL ${MAJOR} binaries cannot be run`);
  }
  const major = /\(PostgreSQL\) (\d+)\./.exec(version)?.[1];
  if (major !== String(MAJOR)) {
    const found =
      major === undefined
        ? "a PostgreSQL of an unknown version"
        : `PostgreSQL ${major}`;
    throw new Error(
      `${bin} holds ${found}, not version ${MAJOR} (set POSTGRES_TEST_BIN to the PostgreSQL ${MAJOR} binaries)`,
    );
  }
  console.log(`[test:pg] ${version.trim()}`);
  return path.resolve(bin);
}

function judgeReport(reportFile, specs, apiDir) {
  let summary;
  try {
    summary = summarizeJestReport(JSON.parse(readFileSync(reportFile, "utf8")));
  } catch (error) {
    console.error(
      `[test:pg] FAIL: Jest report could not be read (${error.message})`,
    );
    return 1;
  }

  const relative = (file) => path.relative(apiDir, file);
  const reported = new Set(summary.files.map(relative));
  const missing = specs.filter((spec) => !reported.has(spec));
  for (const spec of missing) {
    console.error(
      `[test:pg] FAIL: ${spec} did not run (missing from the Jest report)`,
    );
  }
  for (const file of summary.skippedFiles) {
    console.error(`[test:pg] FAIL: ${relative(file)} ran no test`);
  }
  for (const file of summary.failedFiles) {
    console.error(
      `[test:pg] FAIL: ${relative(file)} failed before any test ran`,
    );
  }
  for (const { file, name } of summary.skippedTests) {
    console.error(`[test:pg] FAIL: ${relative(file)} skipped test: ${name}`);
  }
  if (
    summary.ran === 0 ||
    summary.failed ||
    missing.length ||
    summary.skippedFiles.length ||
    summary.failedFiles.length ||
    summary.skippedTests.length
  ) {
    return 1;
  }
  console.log(
    `[test:pg] ${summary.ran} passed across ${specs.length} spec files, 0 skipped`,
  );
  return 0;
}

async function main(args) {
  const apiDir = realpathSync(path.join(repoRoot, "apps", "api"));
  const picked = args.length ? pickSpecs(args, apiDir) : discoverSpecs(apiDir);
  if (!picked.unit.length && !picked.e2e.length) {
    throw new Error("no Postgres specs found");
  }

  const keepReportsDir = reportDir(process.env);
  const env = {
    ...process.env,
    POSTGRES_TEST_BIN: postgresBin(),
    GOGOCASH_TEST_PG: "1",
  };
  const tempReportDir = mkdtempSync(
    path.join(os.tmpdir(), "gogocash-pg-jest-"),
  );
  let status = 0;
  try {
    for (const { kind, npmArgs, jestArgs, reportName } of JEST_SETUPS) {
      const specs = picked[kind];
      if (!specs.length) continue;
      const reportFile = path.join(tempReportDir, reportName);
      const child = spawn(
        "npm",
        [
          ...npmArgs,
          "-w",
          "gogocash-api",
          "--",
          "--no-watchman",
          ...jestArgs,
          "--json",
          `--outputFile=${reportFile}`,
          "--runTestsByPath",
          ...specs,
        ],
        { cwd: repoRoot, stdio: "inherit", env },
      );
      const [code, signal] = await once(child, "close");
      if (keepReportsDir && existsSync(reportFile)) {
        copyFileSync(reportFile, path.join(keepReportsDir, reportName));
      }
      if (signal) {
        console.error(
          `[test:pg] FAIL: ${kind} Jest process exited on ${signal}`,
        );
        return 1;
      }
      const verdict = judgeReport(reportFile, specs, apiDir);
      status = status || code || verdict;
    }
  } finally {
    rmSync(tempReportDir, { recursive: true, force: true });
  }
  return status;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`[test:pg] ${error.message}`);
    process.exitCode = 1;
  }
}
