#!/usr/bin/env node
/**
 * Executable entry for sync-bridge (#3020). The only place the real drivers
 * are named: the MongoDB client, the node-postgres pool and the default
 * transform registry. src/connect.ts composes the ports from them, and
 * src/main.ts owns the flow and the exit codes; see apps/sync-bridge/README.md.
 *
 * Both connection strings come from the environment through src/config.ts and
 * are handed to the drivers only.
 */
import { readFile } from "node:fs/promises";

import { MongoClient } from "mongodb";

import { createTransformRegistry } from "../src/apply/transform-registry.ts";
import type { BridgeConfig } from "../src/config.ts";
import { connectPorts } from "../src/connect.ts";
import { main } from "../src/main.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";

const now = () => new Date();

const connect = (config: BridgeConfig) =>
  connectPorts(config, {
    registry: () => createTransformRegistry(),
    targets: ({ mongo, pg }) => ({
      mongo: new MongoClient(mongo.uri, { appName: "sync-bridge", serverSelectionTimeoutMS: 10_000 }),
      sql: createPgSqlClient({ connectionString: pg.url, applicationName: "sync-bridge", max: 3 }),
    }),
    now,
  });

main(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  readFile: (path) => readFile(path, "utf8"),
  now,
  connect,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // main() reports every expected failure itself; reaching here is a bug.
    // The name only: a message could quote a value.
    const name = error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
    process.stderr.write(`sync-bridge: unexpected ${name}\n`);
    process.exitCode = 1;
  },
);
