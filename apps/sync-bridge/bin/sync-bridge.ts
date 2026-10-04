#!/usr/bin/env node
/**
 * Executable entry for sync-bridge (#3020). The only place the real drivers
 * are named: the MongoDB client, the node-postgres pool, the writer lock's
 * dedicated node-postgres session and the default transform registry. src/connect.ts composes the ports from them, and
 * src/main.ts owns the flow and the exit codes; see apps/sync-bridge/README.md.
 *
 * Both connection strings come from the environment through src/config.ts and
 * are handed to the drivers only. The optional paging webhook and dead-man
 * URLs (SYNC_BRIDGE_PAGE_URL, SYNC_BRIDGE_DEADMAN_URL) are credentials too:
 * src/ops/from-env.ts checks them before anything connects, and they reach
 * only the global fetch.
 */
import { readFile } from "node:fs/promises";

import { MongoClient } from "mongodb";

import { createTransformRegistry } from "../src/apply/transform-registry.ts";
import type { BridgeConfig } from "../src/config.ts";
import { connectPorts } from "../src/connect.ts";
import { EXIT, main } from "../src/main.ts";
import { OpsConfigError } from "../src/ops/credential-url.ts";
import { opsFromEnv, type Ops } from "../src/ops/from-env.ts";
import { createPgSqlClient, openPgLockSession } from "../src/sql/pg.ts";
import { createWriterLock } from "../src/state/writer-lock.ts";

const now = () => new Date();

const connect = (config: BridgeConfig) =>
  connectPorts(config, {
    registry: () => createTransformRegistry(),
    targets: ({ mongo, pg }) => ({
      mongo: new MongoClient(mongo.uri, { appName: "sync-bridge", serverSelectionTimeoutMS: 10_000 }),
      sql: createPgSqlClient({ connectionString: pg.url, applicationName: "sync-bridge", max: 3 }),
      // Its own session, never the pool's: the lock lives as long as it does.
      lock: createWriterLock(() => openPgLockSession({ connectionString: pg.url, applicationName: "sync-bridge-lock" })),
    }),
    now,
  });

/** Value-free lines only: the ops modules report kinds, codes and counts, never a URL. */
const report = (line: string) => {
  process.stderr.write(`sync-bridge: ${line}\n`);
};

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

/** Null after reporting a refused ops configuration; nothing has connected yet. */
function buildOps(): Ops | null {
  try {
    return opsFromEnv(process.env, { fetch: globalThis.fetch, now, report });
  } catch (error) {
    if (error instanceof OpsConfigError) {
      // OpsConfigError messages name the variable and the rule only.
      process.stderr.write(`sync-bridge: ${error.code}: ${error.message}\n`);
      process.exitCode = EXIT.USAGE;
    } else {
      process.stderr.write(`sync-bridge: unexpected ${errorName(error)}\n`);
      process.exitCode = 1;
    }
    return null;
  }
}

const ops = buildOps();
if (ops !== null) {
  main(process.argv.slice(2), {
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    readFile: (path) => readFile(path, "utf8"),
    now,
    connect,
    ...ops,
  })
    .then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        // main() reports every expected failure itself; reaching here is a bug.
        process.stderr.write(`sync-bridge: unexpected ${errorName(error)}\n`);
        process.exitCode = 1;
      },
    )
    .finally(() => {
      // The run is over: abort any ping still in flight so the process exits now.
      ops.heartbeat?.stop();
    });
}
