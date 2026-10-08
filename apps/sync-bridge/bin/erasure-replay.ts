#!/usr/bin/env node
/**
 * Executable entry for the erasure-ledger replay CLI (I9; #3390): drives
 * runErasureReplay (src/erasure/replay.ts) for rollback step 9 / restore
 * drills. Beside flip and export-evidence, so it stays off src/main.ts.
 *
 *   node bin/erasure-replay.ts --environment <preview|production>
 *     --operator <name> (--restore-point <ISO8601> | --t-rb <ISO8601>)
 *     [--apply --confirm-plan-digest <digest>]
 *
 * The privileged Postgres URL comes from SYNC_BRIDGE_FLIP_PG_URL only
 * (3016-FD-EXEC). Optional SYNC_BRIDGE_MONGO_URI enables the dual-store
 * scan and Mongo → sync.erasure_ledger sync. Dry-run is the default.
 * --apply needs a plan digest. No secrets in output.
 */
import { MongoClient } from "mongodb";

import type { ErasureCliConfig, ErasureCliPorts } from "../src/erasure/cli.ts";
import { erasureReplayMain } from "../src/erasure/cli.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";

const APP_NAME = "sync-bridge-erasure-replay";

async function connect(config: ErasureCliConfig): Promise<ErasureCliPorts> {
  const sql = createPgSqlClient({
    connectionString: config.pg.url,
    applicationName: APP_NAME,
    max: 1,
  });
  if (config.mongo === null) {
    return { sql, mongo: null, close: () => sql.end() };
  }

  const mongo = new MongoClient(config.mongo.uri, {
    appName: APP_NAME,
    serverSelectionTimeoutMS: 10_000,
  });
  const close = async () => {
    await Promise.allSettled([mongo.close(), sql.end()]);
  };
  try {
    await mongo.connect();
    return { sql, mongo: mongo.db(config.mongo.database), close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
    ? error.name
    : "non-Error";
}

erasureReplayMain(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  now: () => new Date(),
  connect,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`erasure-replay: unexpected ${errorName(error)}\n`);
    process.exitCode = 1;
  },
);
