#!/usr/bin/env node
/**
 * Runs the Postgres specs against a throwaway PostgreSQL 18. The specs start
 * the server through local-postgres.ts.
 *
 * PG18_BIN defaults to ~/.cache/gogocash-pg18/pgsql/bin, the official
 * EnterpriseDB binary bundle unpacked there (not a system install). A spec
 * that would skip is a failure: this command is the proof the tests ran.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const bin =
  process.env.PG18_BIN ??
  path.join(os.homedir(), ".cache", "gogocash-pg18", "pgsql", "bin");

for (const program of ["postgres", "initdb"]) {
  if (!existsSync(path.join(bin, program))) {
    console.error(
      `no PostgreSQL 18 binaries in ${bin} (set PG18_BIN, or unpack the official bundle under ~/.cache/gogocash-pg18)`,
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
  console.error("the PostgreSQL 18 binaries cannot be run");
  process.exit(1);
}
if (!/\) 18\./.test(version)) {
  console.error(`${bin} holds a PostgreSQL that is not version 18`);
  process.exit(1);
}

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
];

const child = spawn(
  "npm",
  ["test", "-w", "gogocash-api", "--", "--runTestsByPath", ...specs],
  {
    cwd: repoRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      PG18_BIN: bin,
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
