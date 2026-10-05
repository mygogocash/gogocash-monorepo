#!/usr/bin/env node
// The raw-zone spike's command (#3019; zero-loss plan §7.2, decision 10):
// replays one recorded day through the bridge and writes a raw-zone-spike/v1
// report. docs/migration/raw-zone-spike.md is the runbook.
//
//   RAW_ZONE_SPIKE_PG_URL=<throwaway target> node spike/raw-zone/cli.ts \
//     --seed <archive> [--gzip] --oplog <oplog.bson> --db <database> --out <report.json> [...]
//
// The target Postgres URL comes from RAW_ZONE_SPIKE_PG_URL only, never from
// argv, and must pass the bridge's own URL rules (sslmode=verify-full, one
// direct host, no pooler, TLS checks on) before anything connects, because
// the harness's own client uses it too. The report path must not exist yet:
// a report is never overwritten, and it is written with mode 0600.
//
// Exit 0 PASS, 1 FAIL (the report says why), 2 usage or a refused input
// (nothing ran). Output is value-free: codes, counts and milliseconds; never
// the URL, a path value from argv or a document value.

import { accessSync, constants, existsSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ConfigError, parseConfig } from "../../../sync-bridge/src/config.ts";
import { createPgSqlClient, openPgLockSession } from "../../../sync-bridge/src/sql/pg.ts";
import { createWriterLock } from "../../../sync-bridge/src/state/writer-lock.ts";
import { parseSpikeArgs, SpikeUsageError, USAGE, type SpikeArgs } from "./args.ts";
import { runRawZoneSpike } from "./harness.ts";
import type { RawZoneSpikeReport } from "./report.ts";

export const PG_URL_ENV = "RAW_ZONE_SPIKE_PG_URL";

interface Writer {
  write(chunk: string): unknown;
}

export interface SpikeCliDeps {
  /** The process environment: RAW_ZONE_SPIKE_PG_URL and NODE_TLS_REJECT_UNAUTHORIZED are read. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  /** Runs the spike; absent, the real run against the pg targets. Tests pass a fake. */
  run?(args: SpikeArgs, pgUrl: string, log: (line: string) => void): Promise<RawZoneSpikeReport>;
}

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

/**
 * The bridge's URL rules (src/config.ts parsePgUrl), applied through its own
 * parser: the Mongo URI it also needs is a placeholder, because the spike's
 * mongod is local and started later. Returns the refusal code, or null.
 */
function pgUrlRefusal(env: SpikeCliDeps["env"], pgUrl: string, database: string): string | null {
  try {
    parseConfig(["run"], {
      ...env,
      SYNC_BRIDGE_PG_URL: pgUrl,
      SYNC_BRIDGE_MONGO_URI: `mongodb://127.0.0.1:27017/${database}?directConnection=true`,
    });
    return null;
  } catch (error) {
    if (error instanceof ConfigError) return error.code;
    throw error;
  }
}

/** The real run: the harness's own client, and per bridge command a pool and a writer-lock session. */
async function realRun(args: SpikeArgs, pgUrl: string, log: (line: string) => void): Promise<RawZoneSpikeReport> {
  const sql = createPgSqlClient({ connectionString: pgUrl, applicationName: "raw-zone-spike", max: 1 });
  try {
    return await runRawZoneSpike({
      seedArchive: args.seed,
      gzip: args.gzip,
      oplogFile: args.oplog,
      database: args.database,
      ...(args.contractsDir === null ? {} : { contractsDir: args.contractsDir }),
      ...(args.workDir === null ? {} : { tmpRoot: args.workDir }),
      mongod: args.mongod,
      mongorestore: args.mongorestore,
      deadlineMs: args.deadlineMinutes * 60_000,
      targets: {
        pgUrl,
        // As bin/sync-bridge.ts composes them: a pool, and the lock on its own session.
        bridge: () => ({
          sql: createPgSqlClient({ connectionString: pgUrl, applicationName: "raw-zone-spike-bridge", max: 3 }),
          lock: createWriterLock(() => openPgLockSession({ connectionString: pgUrl, applicationName: "raw-zone-spike-lock" })),
        }),
        sql,
      },
      log,
    });
  } finally {
    await sql.end().catch(() => undefined);
  }
}

export async function spikeCli(argv: readonly string[], deps: SpikeCliDeps): Promise<number> {
  const err = (line: string) => void deps.stderr.write(`raw-zone-spike: ${line}\n`);
  let args: SpikeArgs;
  try {
    args = parseSpikeArgs(argv);
  } catch (error) {
    if (!(error instanceof SpikeUsageError)) throw error;
    err(error.message);
    deps.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const pgUrl = deps.env[PG_URL_ENV]?.trim() ?? "";
  if (pgUrl === "") {
    err(`${PG_URL_ENV} is not set: name a throwaway target database (docs/migration/raw-zone-spike.md)`);
    return 2;
  }
  const refusal = pgUrlRefusal(deps.env, pgUrl, args.database);
  if (refusal !== null) {
    err(`${PG_URL_ENV} is refused by the bridge's URL rules (${refusal}); value not echoed`);
    return 2;
  }
  if (existsSync(args.out)) {
    err("the --out report already exists; a report is never overwritten");
    return 2;
  }
  try {
    accessSync(dirname(args.out), constants.W_OK | constants.X_OK);
  } catch {
    err("the --out report's directory is missing or not writable");
    return 2;
  }

  const report = await (deps.run ?? realRun)(args, pgUrl, err);
  // wx: created here, never replacing a file that appeared during the run.
  writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  const p99 = report.apply_ms.p99 === null ? "none" : `${report.apply_ms.p99} ms`;
  deps.stdout.write(
    `${report.schema} ${report.status}${report.failure === null ? "" : ` (${report.failure})`}: ` +
      `${report.groups} groups, apply p99 ${p99}, WAL ${report.pg?.wal_bytes ?? "none"} bytes\n`,
  );
  return report.status === "PASS" ? 0 : 1;
}

const invoked = process.argv[1] === undefined ? null : realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  spikeCli(process.argv.slice(2), { env: process.env, stdout: process.stdout, stderr: process.stderr }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`raw-zone-spike: unexpected ${errorName(error)}\n`);
      process.exitCode = 1;
    },
  );
}
