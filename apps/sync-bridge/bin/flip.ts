#!/usr/bin/env node
/**
 * Executable entry for the flip/rollback CLI (#3389): drives runFlip and
 * runRollback (src/flip/flip.ts, src/flip/rollback.ts) in the plan §8 / §8.1
 * order. Beside export-evidence, so it stays off src/main.ts.
 *
 *   node bin/flip.ts flip|rollback --environment <preview|production>
 *     --operator <name> --input <absolute path>
 *     [--apply --confirm-plan-digest <digest>]
 *
 * The privileged Postgres URL comes from SYNC_BRIDGE_FLIP_PG_URL only
 * (3016-FD-EXEC). Dry-run is the default. --apply needs a plan digest.
 * For rollback apply, the reverse mirror's Mongo target and echo key come
 * from SYNC_BRIDGE_REVERSE_MONGO_URI and SYNC_BRIDGE_ECHO_KEY_FILE (and
 * SYNC_BRIDGE_REVERSE_PG_URL for write intents), under the same rules as
 * reverse-run. Contracted reverse namespaces are not wired yet (same as
 * reverse-run); a queued outbox row then fails closed as ns-unconfigured.
 */
import { MongoClient } from "mongodb";

import { ConfigError, parseReverseConfig } from "../src/config.ts";
import { flipMain, type FlipCliConfig, type FlipCliPorts } from "../src/flip/cli.ts";
import type { RollbackFileInput } from "../src/flip/input.ts";
import { createReverseConsumer, type ReverseConsumer } from "../src/reverse/consumer.ts";
import { createPathsHasher } from "../src/reverse/echo/paths-hash.ts";
import { connectReversePorts, readEchoKeyFile } from "../src/reverse/service.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";

const APP_NAME = "sync-bridge-flip";

const EMPTY_DRAIN = {
  rows: 0,
  documents: 0,
  batches: 0,
  drained: true,
  updated: 0,
  replaced: 0,
  upserted: 0,
  deleted: 0,
  deletedAbsent: 0,
} as const;

async function connect(config: FlipCliConfig): Promise<FlipCliPorts> {
  const sql = createPgSqlClient({ connectionString: config.pg.url, applicationName: APP_NAME, max: 1 });
  return { sql, close: () => sql.end() };
}

/**
 * Dry-run: a stub drain the planner only type-checks. Apply: the reverse
 * mirror's Mongo target with no contracted namespaces yet (reverse-run's
 * same empty set); the flip SQL client holds the drain transaction.
 */
async function buildConsumer(
  sql: SqlClient,
  _input: RollbackFileInput,
  options: { readonly apply: boolean },
): Promise<{
  readonly consumer: Pick<ReverseConsumer, "drain">;
  close(): Promise<void>;
}> {
  if (!options.apply) {
    return {
      consumer: {
        drain: async () => EMPTY_DRAIN,
      },
      close: async () => undefined,
    };
  }

  // Synthetic reverse-run argv so parseReverseConfig accepts it; the flip CLI
  // never takes reverse flags on its own argv.
  let reverseConfig;
  try {
    reverseConfig = parseReverseConfig(["reverse-run"], process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new Error(`rollback apply needs the reverse mirror's targets (${error.code})`);
    }
    throw error;
  }

  const ports = await connectReversePorts(reverseConfig, {
    targets: ({ mongo, pg }) => ({
      mongo: mongo === null ? null : new MongoClient(mongo.uri, { appName: "sync-bridge-flip-reverse", serverSelectionTimeoutMS: 10_000 }),
      sql: createPgSqlClient({ connectionString: pg.url, applicationName: "sync-bridge-flip-reverse", max: 3 }),
    }),
    writeTimeoutMS: 30_000,
  });
  if (ports.target === null) {
    await ports.close();
    throw new Error("rollback apply needs SYNC_BRIDGE_REVERSE_MONGO_URI");
  }

  const hasher = createPathsHasher(readEchoKeyFile(reverseConfig.echoKeyFile!));
  const consumer = createReverseConsumer({
    sql,
    target: ports.target,
    namespaces: [],
    intents: { sql: ports.intents, hasher },
  });
  return {
    consumer,
    close: () => ports.close(),
  };
}

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

flipMain(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  now: () => new Date(),
  connect,
  buildConsumer,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`flip: unexpected ${errorName(error)}\n`);
    process.exitCode = 1;
  },
);
