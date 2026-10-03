/**
 * Shared harness for the rs0 suites. They run the real CLI path in process:
 * `main()` with the real step registry and the real `connectMongo`, against a
 * disposable local replica set named by OPS_RUN_TEST_MONGO_URI (for example
 * `mongodb://127.0.0.1:27017/?replicaSet=rs0`). Only G4 is a fake, injected
 * through deps exactly as cli.test.ts does, because no drill evidence exists
 * locally.
 *
 * Without the URI the suites skip; with OPS_RUN_REQUIRE_MONGO=1 a missing URI
 * is a failure, so CI cannot pass by skipping.
 */

import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";

import { MongoClient, type Db } from "mongodb";

import { createCommandGuard } from "../../src/commands.ts";
import { EXIT, main, type Deps } from "../../src/main.ts";
import { registry } from "../../src/steps/index.ts";
import { connectMongo } from "../../src/target.ts";
import type { DatabaseName, OpsConnection, OpsDb, StepContext } from "../../src/types.ts";

export { EXIT };

const BASE_URI = process.env.OPS_RUN_TEST_MONGO_URI;
const REQUIRED = process.env.OPS_RUN_REQUIRE_MONGO === "1";

/** Read allowlist, spelled out so the suites do not trust commands.ts to classify. */
const READS = new Set([
  "listCollections",
  "listDatabases",
  "count",
  "aggregate",
  "find",
  "usersInfo",
  "rolesInfo",
  "getClusterParameter",
  "getParameter",
  "serverStatus",
  "replSetGetStatus",
  "hello",
  "ping",
  "getCmdLineOpts",
]);

/**
 * Registers `body` as an rs0 test, skipped without a URI unless the URI is
 * required, in which case a missing URI fails the run.
 */
export function rs0Test(name: string, body: (t: TestContext) => Promise<void>): void {
  if (BASE_URI) {
    test(name, { timeout: 120_000 }, body);
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("OPS_RUN_REQUIRE_MONGO=1 but OPS_RUN_TEST_MONGO_URI is not set.");
    });
  } else {
    test(name, { skip: "OPS_RUN_TEST_MONGO_URI is not set" }, () => {});
  }
}

/** The test URI with `database` as its path, keeping hosts and options. */
function uriFor(database: string): string {
  const match = /^(mongodb(?:\+srv)?:\/\/[^/?]+)\/?[^?]*(\?.*)?$/.exec(BASE_URI ?? "");
  assert.ok(match, "OPS_RUN_TEST_MONGO_URI must be a mongodb:// URI");
  return `${match[1]}/${database}${match[2] ?? ""}`;
}

/** Called around each command ops-run sends, to stand in for a concurrent app write. */
export interface RunHooks {
  beforeSend?(command: string): Promise<void>;
}

export interface Rs0 {
  database: string;
  client: MongoClient;
  db: Db;
  /** Command names ops-run sent, across every run in this suite. */
  sent: string[];
  /** The same commands with the database each was sent to, in order. */
  calls: Array<{ database: DatabaseName; command: string }>;
  writesSent(): string[];
  /** Runs the CLI the way bin/ops-run.ts does, with a fresh G4 PASS. */
  run(argv: string[], hooks?: RunHooks): Promise<{ code: number; stdout: string; stderr: string }>;
  /** A read-phase guarded StepContext, for re-planning a step directly. */
  ctx(): StepContext;
  close(): Promise<void>;
}

export async function openRs0(prefix: string): Promise<Rs0> {
  const database = `${prefix}_${process.pid}_${Date.now().toString(36)}`;
  const client = new MongoClient(uriFor(database), { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  const db = client.db(database);
  await db.dropDatabase();
  const sent: string[] = [];
  const calls: Rs0["calls"] = [];

  const spied = (connection: OpsConnection, hooks: RunHooks): OpsConnection => ({
    command: async (name, doc) => {
      const command = Object.keys(doc)[0] ?? "";
      sent.push(command);
      calls.push({ database: name, command });
      await hooks.beforeSend?.(command);
      return connection.command(name, doc);
    },
    close: () => connection.close(),
  });

  // Mirrors connectMongo: `listed:<name>` is the database `<name>`.
  const plain: OpsDb = {
    command: (name, doc) =>
      (name === "target" ? db : client.db(name.startsWith("listed:") ? name.slice("listed:".length) : name)).command(doc),
  };

  return {
    database,
    client,
    db,
    sent,
    calls,
    writesSent: () => sent.filter((name) => !READS.has(name)),
    async run(argv, hooks = {}) {
      let stdout = "";
      let stderr = "";
      const deps: Deps = {
        connect: async (target, appName) => spied(await connectMongo(target, appName), hooks),
        g4: {
          newestScheduledPass: async () => ({ runId: "rs0-drill-1", finishedAt: new Date(Date.now() - 60_000) }),
        },
        now: () => new Date(),
        env: { OPS_RUN_MONGO_URI: uriFor(database) },
        steps: registry,
        stdout: { write: (chunk: string) => (stdout += chunk) },
        stderr: { write: (chunk: string) => (stderr += chunk) },
        stdin: Readable.from([]),
      };
      const code = await main(argv, deps);
      return { code, stdout, stderr };
    },
    ctx: () => ({ db: createCommandGuard(plain).db, database, mode: "dry-run" }),
    async close() {
      await db.dropDatabase();
      await client.close();
    },
  };
}

export function digestOf(stdout: string): string {
  const match = /^plan_digest: ([0-9a-f]{16})$/m.exec(stdout);
  assert.ok(match, `no plan_digest line in the dry-run output:\n${stdout}`);
  return match[1]!;
}

export const APPLY = ["--apply", "--operator", "rs0-test", "--environment", "preview"];
/** The digest inputs apply requires, passed on a dry-run so its digest can confirm that apply. */
export const DRY = ["--environment", "preview"];
