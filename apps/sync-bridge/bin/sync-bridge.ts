#!/usr/bin/env node
/**
 * Executable entry for sync-bridge (#3020). The only place the real drivers
 * are named: the MongoDB client, the node-postgres pool, the writer lock's
 * dedicated node-postgres session and the default transform registry. src/connect.ts composes the ports from them, and
 * src/main.ts owns the flow and the exit codes; see apps/sync-bridge/README.md.
 *
 * `status` is dispatched here, before main() and before the ops are built:
 * it reads only, so it never pages or pings the dead-man, and src/status/
 * owns its flow and exits. For `init --archive-meta -` main() reads the
 * archive-meta line from stdin through src/status/archive-meta-input.ts, and
 * a successful init prints the sha256 of the bytes it read.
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
import type { BridgeConfig, StatusConfig } from "../src/config.ts";
import { connectPorts } from "../src/connect.ts";
import { EXIT, main } from "../src/main.ts";
import { OpsConfigError } from "../src/ops/credential-url.ts";
import { opsFromEnv, type Ops } from "../src/ops/from-env.ts";
import { createPgSqlClient, openPgLockSession } from "../src/sql/pg.ts";
import { createWriterLock } from "../src/state/writer-lock.ts";
import { archiveMetaDigestLine, archiveMetaInput } from "../src/status/archive-meta-input.ts";
import { connectStatusPorts } from "../src/status/ports.ts";
import { runStatus } from "../src/status/status.ts";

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

/** status's clients: its own application names, and one pooled connection, for one SELECT at a time. */
const connectStatus = async (config: StatusConfig) =>
  connectStatusPorts(config, ({ mongo, pg }) => ({
    mongo: new MongoClient(mongo.uri, { appName: "sync-bridge-status", serverSelectionTimeoutMS: 10_000 }),
    sql: createPgSqlClient({ connectionString: pg.url, applicationName: "sync-bridge-status", max: 1 }),
  }));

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

const argv = process.argv.slice(2);

/** Sets the exit code main() or runStatus() returned; reaching the rejection is a bug, reported by name. */
function finish(run: Promise<number>, after: (code: number) => void = () => undefined): Promise<void> {
  return run.then(
    (code) => {
      process.exitCode = code;
      after(code);
    },
    (error: unknown) => {
      // Both report every expected failure themselves.
      process.stderr.write(`sync-bridge: unexpected ${errorName(error)}\n`);
      process.exitCode = 1;
    },
  );
}

if (argv[0] === "status") {
  void finish(
    runStatus(argv, {
      env: process.env,
      stdout: process.stdout,
      stderr: process.stderr,
      now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      connect: connectStatus,
    }),
  );
} else {
  const ops = buildOps();
  if (ops !== null) {
    // Only `init` reads it, and stdin only for `-`.
    const archiveMeta = archiveMetaInput({ stdin: () => process.stdin, readFile: (path) => readFile(path) });
    void finish(
      main(argv, {
        env: process.env,
        stdout: process.stdout,
        stderr: process.stderr,
        readFile: archiveMeta.read,
        now,
        connect,
        ...ops,
      }),
      (code) => {
        // Set only by init's read, and printed only once init recorded the bounds.
        const digest = archiveMeta.digest();
        if (code === EXIT.OK && digest !== null) process.stdout.write(`sync-bridge: ${archiveMetaDigestLine(digest)}\n`);
      },
    ).finally(() => {
      // The run is over: abort any ping still in flight so the process exits now.
      ops.heartbeat?.stop();
    });
  }
}
