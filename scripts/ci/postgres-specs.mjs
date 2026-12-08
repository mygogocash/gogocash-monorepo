#!/usr/bin/env node
/**
 * postgres-specs: the plan, shard reports, and summary for running apps/api
 * PostgreSQL 19 specs (`npm run test:pg -w gogocash-api -- <shard>`) on Depot
 * runners in shards (#6422).
 *
 *   node scripts/ci/postgres-specs.mjs plan --mode affected|full --shards <n> [--base <ref>]
 *   node scripts/ci/postgres-specs.mjs shard-report --reports <dir> --shard <i> --total <n>
 *     --files "<spec> ..." --outcome <step outcome> --started-at <epoch s> --out <file>
 *   node scripts/ci/postgres-specs.mjs summary --dir <dir> --shards <n> --started-at <epoch s>
 *     --plan-result <result> [--plan-finished-at <epoch s>] [--summary-started-at <epoch s>]
 *     [--out <file>]
 */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  apiGraph,
  changedFiles,
  fullListTriggers,
  joinShards,
  moduleFileLookup,
  parsePlanInputs,
  selectAffected,
  shardReport,
  shardSpecs,
} from "./mongo-specs.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const API_PREFIX = "apps/api/";
const SAFE_SPEC_PATH = /^[A-Za-z0-9_./-]+$/;

const LEGACY_PG_SPECS = [
  "src/app-chrome/app-chrome.postgres.prisma.spec.ts",
  "src/data-access/postgres/postgres-pool.spec.ts",
  "src/data-access/postgres/transaction.postgres.adapter.spec.ts",
];

// Dual-store specs require both MongoDB and PostgreSQL; test:pg runs PG-only.
const DUAL_STORE_SPECS = new Set([
  "src/admin/discover/discover.recorded.postgres.spec.ts",
  "src/admin/search/search-terms.recorded.postgres.spec.ts",
  "src/admin/tracking-test-orders/tracking-test-orders.recorded.postgres.spec.ts",
  "src/app-chrome/app-chrome.recorded.postgres.spec.ts",
  "src/app-open-popup/app-open-popup.recorded.postgres.spec.ts",
  "src/daily-checkin/daily-checkin-claim.mutants.postgres.spec.ts",
  "src/daily-checkin/daily-checkin-claim.postgres.spec.ts",
  "src/home-layout/home-layout.recorded.postgres.spec.ts",
  "src/ops-alert/ops-alert-delivery.recorded.postgres.spec.ts",
  "src/ops-alert/partner-order-notice.recorded.postgres.spec.ts",
  "src/ops-alert/scheduler-health.recorded.postgres.spec.ts",
  "src/ops-alert/shop-orders-watch-runs.recorded.postgres.spec.ts",
  "src/ops-alert/untagged-order-alert-settings.recorded.postgres.spec.ts",
]);

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function filesWithSuffix(apiDir, folder, suffix) {
  const root = path.join(apiDir, folder);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) =>
      toPosix(path.relative(apiDir, path.join(entry.parentPath, entry.name))),
    );
}

/** Discover all PG-only specs under apps/api (mirroring scripts/postgres-test.mjs). */
export function findPostgresSpecs(apiDir) {
  const unit = new Set(
    filesWithSuffix(apiDir, "src", ".postgres.spec.ts").filter(
      (spec) => !DUAL_STORE_SPECS.has(spec),
    ),
  );
  for (const legacy of LEGACY_PG_SPECS) {
    if (existsSync(path.join(apiDir, legacy))) {
      unit.add(legacy);
    }
  }
  const e2e = filesWithSuffix(apiDir, "test", ".postgres.e2e-spec.ts");
  return [...unit, ...e2e].sort();
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(`refused: unexpected positional argument "${arg}"`);
    }
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        out[arg.slice(2)] = "true";
      } else {
        out[arg.slice(2)] = next;
        i += 1;
      }
    }
  }
  return out;
}

function wholeNumber(value, label) {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `refused: --${label} must be a whole number (got "${raw}")`,
    );
  }
  return Number(raw);
}

function appendOutput(outputPath, values) {
  if (!outputPath) return;
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  appendFileSync(outputPath, `${lines.join("\n")}\n`);
}

function appendSummary(text) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  appendFileSync(summaryPath, text);
}

/** Plan affected or full PG specs and partition them across shards. */
export function buildPostgresPlan({
  apiDir,
  mode,
  shards,
  changed,
  repoRoot = path.resolve(apiDir, "../.."),
  graph = apiGraph(apiDir),
}) {
  const specs = findPostgresSpecs(apiDir);
  const unsafe = specs.filter((spec) => !SAFE_SPEC_PATH.test(spec));
  if (unsafe.length > 0) {
    throw new Error(
      `refused: spec path(s) the shard step cannot pass safely: ${unsafe.join(", ")}`,
    );
  }

  let selected;
  let apiChanged = [];
  let fullList = [];
  let notes = [];

  if (mode === "full") {
    selected = specs.map((spec) => ({ spec, reasons: ["full"] }));
  } else {
    apiChanged = changed.files
      .filter((file) => file.startsWith(API_PREFIX))
      .map((file) => file.slice(API_PREFIX.length));
    fullList = fullListTriggers({ repoRoot, changed: changed.files, graph });
    for (const file of changed.files) {
      if (
        file === "scripts/postgres-test.mjs" ||
        file === "scripts/ci/postgres-specs.mjs" ||
        file === ".depot/workflows/postgres-specs.yml"
      ) {
        fullList.push({
          file,
          reason: "Postgres runner, planner, or workflow",
        });
      }
    }
    if (fullList.length > 0) {
      const reason = `full list: ${fullList[0].file} changed${fullList.length > 1 ? ` (and ${fullList.length - 1} more)` : ""}`;
      selected = specs.map((spec) => ({ spec, reasons: [reason] }));
    } else {
      ({ selected, notes } = selectAffected({
        specs,
        changed: apiChanged,
        outside: changed.files.filter((file) => !file.startsWith(API_PREFIX)),
        graph,
        hasModuleFile: moduleFileLookup(apiDir),
      }));
    }
  }

  const files = selected.map(({ spec }) => spec);
  const weightOf = (spec) => {
    try {
      return statSync(path.join(apiDir, spec)).size;
    } catch {
      return 0;
    }
  };
  const planned = files.length > 0 ? shardSpecs(files, shards, weightOf) : [];
  const matrix = {
    include:
      planned.length > 0
        ? planned.map((shard) => ({
            shard: shard.shard,
            total: planned.length,
            count: shard.files.length,
            files: shard.files.join(" "),
          }))
        : [{ shard: 0, total: 0, count: 0, files: "" }],
  };

  return {
    mode,
    specsInRepo: specs.length,
    apiChanged,
    selected,
    fullList,
    notes,
    shards: planned,
    matrix,
  };
}

/** CLI entrypoint for plan, shard-report, and summary subcommands. */
export function main(
  argv,
  { repoRoot = REPO_ROOT, now = () => Date.now() / 1000 } = {},
) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const apiDir = path.join(repoRoot, "apps", "api");

  if (command === "plan") {
    const { mode, shards } = parsePlanInputs({
      mode: args.mode,
      shards: args.shards,
    });
    const base = args.base ?? "origin/main";
    const changed =
      mode === "affected"
        ? changedFiles(repoRoot, base)
        : { mergeBase: "", files: [] };
    const plan = buildPostgresPlan({ apiDir, mode, shards, changed, repoRoot });
    console.log(
      `[postgres-specs] mode ${mode}: ${plan.selected.length} of ${plan.specsInRepo} spec files in ${plan.shards.length} shard(s)`,
    );
    appendOutput(process.env.GITHUB_OUTPUT, {
      matrix: JSON.stringify(plan.matrix),
      count: plan.selected.length,
      shards: plan.shards.length,
      finished_at: Math.floor(now()),
    });
    appendSummary(
      `## PostgreSQL 19 specs: plan\n\n- Mode: \`${plan.mode}\`\n- Selected: ${plan.selected.length} of ${plan.specsInRepo} specs\n- Shards: ${plan.shards.length}\n`,
    );
    return 0;
  }

  if (command === "shard-report") {
    const report = shardReport({
      reportsDir: args.reports,
      apiDir,
      shard: wholeNumber(args.shard, "shard"),
      total: wholeNumber(args.total, "total"),
      files: String(args.files ?? "")
        .split(" ")
        .filter(Boolean),
      outcome: String(args.outcome ?? ""),
      startedAt: wholeNumber(args["started-at"], "started-at"),
      finishedAt: now(),
    });
    writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `[postgres-specs] shard ${report.shard}: ${report.suites.length} suites, ${report.missing.length} missing, outcome ${report.outcome}`,
    );
    return 0;
  }

  if (command === "summary") {
    const expectedShards = wholeNumber(args.shards || "0", "shards");
    const reports = existsSync(args.dir)
      ? readdirSync(args.dir)
          .filter((name) => /^postgres-specs-shard-\d+\.json$/.test(name))
          .map((name) =>
            JSON.parse(readFileSync(path.join(args.dir, name), "utf8")),
          )
      : [];
    const joined = joinShards({
      reports,
      expectedShards,
      planResult: String(args["plan-result"] ?? ""),
      startedAt: wholeNumber(args["started-at"] || "0", "started-at"),
      finishedAt: now(),
      planFinishedAt: wholeNumber(
        args["plan-finished-at"] || "0",
        "plan-finished-at",
      ),
      summaryStartedAt: wholeNumber(
        args["summary-started-at"] || "0",
        "summary-started-at",
      ),
    });
    if (args.out) {
      writeFileSync(args.out, `${JSON.stringify(joined, null, 2)}\n`);
    }
    const text = `## PostgreSQL 19 specs: summary\n\n- Shards: ${reports.length}/${expectedShards}\n- Suites: ${joined.suiteCount}\n- Missing: ${joined.missing.length}\n- OK: ${joined.ok}\n`;
    appendSummary(text);
    process.stdout.write(text);
    return joined.ok ? 0 : 1;
  }

  throw new Error(
    `refused: unknown command "${command ?? ""}": give plan, shard-report or summary`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[postgres-specs] ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
