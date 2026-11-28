#!/usr/bin/env node
/**
 * Runs the Postgres specs against a throwaway PostgreSQL 19. The specs start
 * the server through local-postgres.ts.
 *
 * POSTGRES_TEST_BIN defaults to ~/.cache/gogocash-pg19/pgsql/bin, the official
 * EnterpriseDB binary bundle unpacked there (not a system install). This run
 * is the one place with a default: it hands the folder to the specs in
 * POSTGRES_TEST_BIN, and the helper starts a server only from that variable,
 * so a plain `npm test` starts none. This command is the proof the tests
 * ran: a spec file that checks GOGOCASH_TEST_PG fails instead of skipping,
 * and the run's Tests line shows any other skip, so a proof quotes 0 skipped.
 *
 * PG18_BIN named the binaries before #6864 moved the specs to PostgreSQL 19.
 * The run refuses to start while it is set, so an old shell setting cannot
 * point it at the old binaries.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The major version the specs run on; local-postgres.ts checks the same. */
const MAJOR = 19;

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

if (process.env.PG18_BIN !== undefined) {
  console.error(
    `PG18_BIN is set, but the Postgres specs run on PostgreSQL ${MAJOR} now and take their binaries from POSTGRES_TEST_BIN: unset PG18_BIN (and set POSTGRES_TEST_BIN if the binaries are not in ~/.cache/gogocash-pg${MAJOR}/pgsql/bin)`,
  );
  process.exit(1);
}

// An empty value counts as not set, as it does in local-postgres.ts.
const bin =
  process.env.POSTGRES_TEST_BIN ||
  path.join(os.homedir(), ".cache", `gogocash-pg${MAJOR}`, "pgsql", "bin");

for (const program of ["postgres", "initdb"]) {
  if (!existsSync(path.join(bin, program))) {
    console.error(
      `no PostgreSQL ${MAJOR} binaries in ${bin} (set POSTGRES_TEST_BIN, or unpack the official bundle under ~/.cache/gogocash-pg${MAJOR})`,
    );
    process.exit(1);
  }
}

let version = "";
try {
  version = execFileSync(path.join(bin, "postgres"), ["--version"], {
    encoding: "utf8",
  });
} catch {
  console.error(`the PostgreSQL ${MAJOR} binaries cannot be run`);
  process.exit(1);
}
const major = /\(PostgreSQL\) (\d+)\./.exec(version)?.[1];
if (major !== String(MAJOR)) {
  const found =
    major === undefined
      ? "a PostgreSQL of an unknown version"
      : `PostgreSQL ${major}`;
  console.error(
    `${bin} holds ${found}, not version ${MAJOR} (set POSTGRES_TEST_BIN to the PostgreSQL ${MAJOR} binaries)`,
  );
  process.exit(1);
}
// The run's log names the version of the binaries the throwaway servers
// start from.
console.log(`[test:pg] ${version.trim()}`);

const specs = [
  "src/data-access/postgres/postgres-pool.spec.ts",
  "src/data-access/postgres/postgres-pool-redaction.postgres.spec.ts",
  "src/data-access/postgres/transaction.contract.postgres.spec.ts",
  "src/data-access/postgres/transaction.contract.production-pool.postgres.spec.ts",
  "src/data-access/postgres/transaction.postgres.adapter.spec.ts",
  "src/data-access/postgres/apply-migration.postgres.spec.ts",
  "src/data-access/postgres/migration-runner.postgres.spec.ts",
  "src/data-access/postgres/migrate-cli.postgres.spec.ts",
  "src/data-access/postgres/transaction-store.boot.postgres.spec.ts",
  "src/data-access/postgres/prisma-pg-leak.spec.ts",
  "src/daily-checkin/daily-checkin-claim.module.postgres.spec.ts",
  "src/data-access/postgres/core-money-unique-keys.postgres.spec.ts",
  "src/data-access/postgres/money-vectors.postgres.spec.ts",
  "src/data-access/postgres/schema-drift.postgres.spec.ts",
  // #6864 Part 1 added the five below. Not on this list: the five specs that
  // also need MongoDB (run them through `npm run test:mongo` with
  // POSTGRES_TEST_BIN set), app-chrome.postgres.server-facts.spec.ts (it runs
  // only against POSTGRES_TEST_URL) and the helper's own local-postgres.spec.ts.
  "src/data-access/postgres/prisma-client.spec.ts",
  "src/app-chrome/app-chrome.port.contract.postgres.spec.ts",
  "src/app-chrome/app-chrome.postgres.prisma.spec.ts",
  // #6410 Part 1a. Not on this list: home-layout.parity.spec.ts and
  // home-layout.recorded.postgres.spec.ts also need MongoDB (run them through
  // `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/home-layout/home-layout.port.contract.postgres.spec.ts",
  // #6410 Part 2a. Not on this list: app-open-popup.parity.spec.ts and
  // app-open-popup.recorded.postgres.spec.ts also need MongoDB (run them
  // through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/app-open-popup/app-open-popup.port.contract.postgres.spec.ts",
  // #6417 Part 4a. Not on this list: tracking-test-orders.parity.spec.ts and
  // tracking-test-orders.recorded.postgres.spec.ts also need MongoDB (run them
  // through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/admin/tracking-test-orders/tracking-test-orders.port.contract.postgres.spec.ts",
  // #6416 Part 1a. Not on this list: ops-alert-delivery.parity.spec.ts and
  // ops-alert-delivery.recorded.postgres.spec.ts also need MongoDB (run them
  // through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/ops-alert/ops-alert-delivery.port.contract.postgres.spec.ts",
  "src/ops-alert/alert-ledger.port.contract.postgres.spec.ts",
  // #6416 Part 1b. Not on this list: partner-order-notice.parity.spec.ts and
  // partner-order-notice.recorded.postgres.spec.ts also need MongoDB (run them
  // through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/ops-alert/partner-order-notice.port.contract.postgres.spec.ts",
  // #6416 Part 1c. Not on this list: scheduler-health.parity.spec.ts and
  // scheduler-health.recorded.postgres.spec.ts also need MongoDB (run them
  // through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/ops-alert/scheduler-health.port.contract.postgres.spec.ts",
  // #6416 Part 1d. Not on this list: shop-orders-watch-runs.parity.spec.ts and
  // shop-orders-watch-runs.recorded.postgres.spec.ts also need MongoDB (run
  // them through `npm run test:mongo` with POSTGRES_TEST_BIN set).
  "src/ops-alert/shop-orders-watch-runs.port.contract.postgres.spec.ts",
  "src/daily-checkin/daily-checkin.port.contract.postgres.spec.ts",
  "src/point/point.port.contract.postgres.spec.ts",
];

const child = spawn(
  "npm",
  ["test", "-w", "gogocash-api", "--", "--runTestsByPath", ...specs],
  {
    cwd: repoRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      POSTGRES_TEST_BIN: bin,
      GOGOCASH_TEST_PG: "1",
    },
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
