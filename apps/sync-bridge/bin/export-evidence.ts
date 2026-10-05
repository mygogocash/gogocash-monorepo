#!/usr/bin/env node
/**
 * Executable entry for export-evidence (#3020 S4): writes the bridge's D4 exit
 * evidence (src/evidence/cli.ts) for scripts/migration/d4-exit-status.mjs.
 *
 *   node bin/export-evidence.ts --environment <preview|production> --out <dir>
 *
 * The real drivers are composed here the way bin/sync-bridge.ts composes them,
 * from the targets parseConfig returns: the MongoDB client and a one-connection
 * node-postgres pool, each with its own application name so a DBA can tell
 * the export's sessions from the bridge's. Both connection strings come from
 * the environment only and are handed to the drivers only. The export reads
 * only: listCollections on the source and one READ ONLY transaction on the
 * bridge's store.
 */
import { MongoClient } from "mongodb";

import type { BridgeConfig } from "../src/config.ts";
import { exportEvidenceMain, type EvidencePorts } from "../src/evidence/cli.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";

const APP_NAME = "sync-bridge-evidence";

async function connect(config: BridgeConfig): Promise<EvidencePorts> {
  const mongo = new MongoClient(config.mongo.uri, { appName: APP_NAME, serverSelectionTimeoutMS: 10_000 });
  const sql = createPgSqlClient({ connectionString: config.pg.url, applicationName: APP_NAME, max: 1 });
  const close = async () => {
    await Promise.allSettled([mongo.close(), sql.end()]);
  };
  try {
    await mongo.connect();
    return { sql, db: mongo.db(config.mongo.database), close };
  } catch (error) {
    // The connect error is the one worth reporting; closing a client that
    // never connected adds nothing to it.
    await close();
    throw error;
  }
}

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

exportEvidenceMain(process.argv.slice(2), {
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
    // exportEvidenceMain reports every expected failure itself; reaching here is a bug.
    process.stderr.write(`export-evidence: unexpected ${errorName(error)}\n`);
    process.exitCode = 1;
  },
);
