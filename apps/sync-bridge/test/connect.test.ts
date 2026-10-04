// The composition of the real ports (src/connect.ts), on fakes: no
// connection is ever opened. A failure at any step must leave no client open,
// because an open MongoDB or Postgres client keeps the process alive: main()
// would print its exit 4 and the process would then hang, so a supervisor
// would never see the exit, restart the bridge or alert.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { MongoClient } from "mongodb";

import { RegistryError, type TransformRegistry } from "../src/apply/transform-registry.ts";
import { parseConfig, type BridgeConfig } from "../src/config.ts";
import { connectPorts, type ConnectParts } from "../src/connect.ts";
import type { SqlClient } from "../src/sql/client.ts";
import type { WriterLock } from "../src/state/writer-lock.ts";

const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
};
const RUN: BridgeConfig = parseConfig(["run"], ENV);
const INIT: BridgeConfig = parseConfig(["init", "--archive-meta", "/a.json"], ENV);

const REGISTRY: TransformRegistry = {
  resolve: () => "raw-only",
  dispose: (_ns, doc) => doc,
};

interface Faults {
  registry?: unknown;
  connect?: unknown;
  db?: unknown;
  query?: unknown;
}

/** Records every step, in order; each fault makes that step throw. */
class Fakes {
  readonly calls: string[] = [];
  private readonly faults: Faults;

  constructor(faults: Faults = {}) {
    this.faults = faults;
  }

  parts(): ConnectParts {
    const { calls, faults } = this;
    const step = (name: keyof Faults | "targets" | "mongo.close" | "sql.end" | "lock.acquire" | "lock.close") => {
      calls.push(name);
      const fault = faults[name as keyof Faults];
      if (fault !== undefined) throw fault;
    };
    const mongo = {
      connect: async () => step("connect"),
      close: async () => step("mongo.close"),
      db: () => {
        step("db");
        return {};
      },
    } as unknown as MongoClient;
    const sql: SqlClient & { end(): Promise<void> } = {
      query: async () => {
        step("query");
        return { rows: [], rowCount: 0 };
      },
      transaction: async (fn) => fn(sql),
      end: async () => step("sql.end"),
    };
    const lock: WriterLock = {
      acquire: async () => {
        step("lock.acquire");
        return 1n;
      },
      held: false,
      confirm: async () => undefined,
      close: async () => step("lock.close"),
    };
    return {
      registry: () => {
        step("registry");
        return REGISTRY;
      },
      targets: () => {
        step("targets");
        return { mongo, sql, lock };
      },
      now: () => new Date("2026-10-03T00:00:00.000Z"),
    };
  }

  closes(): string[] {
    return this.calls.filter((call) => call === "mongo.close" || call === "sql.end" || call === "lock.close").sort();
  }
}

test("a registry that cannot be built fails before any client exists", async () => {
  const fault = new RegistryError("contract-invalid", "broken.json");
  const fakes = new Fakes({ registry: fault });
  await assert.rejects(connectPorts(RUN, fakes.parts()), (error: unknown) => error === fault);
  assert.deepEqual(fakes.calls, ["registry"], "no client is created, so none can be left open");
});

test("a failure after the MongoDB connect closes both clients and the lock", async () => {
  for (const [config, faults] of [
    [RUN, { connect: new Error("connect") }],
    [RUN, { db: new Error("db") }],
    [INIT, { query: new Error("schema") }],
  ] as const) {
    const fakes = new Fakes(faults);
    await assert.rejects(connectPorts(config, fakes.parts()), JSON.stringify(Object.keys(faults)));
    assert.deepEqual(fakes.closes(), ["lock.close", "mongo.close", "sql.end"], `${Object.keys(faults)[0]} must close both clients and the lock`);
  }
});

test("a successful connect closes nothing until close()", async () => {
  const fakes = new Fakes();
  const ports = await connectPorts(RUN, fakes.parts());
  assert.deepEqual(fakes.closes(), []);
  assert.equal(fakes.calls.indexOf("registry"), 0, "the registry is built before any client");
  assert.ok(!fakes.calls.includes("query"), "run never runs DDL");
  assert.ok(!fakes.calls.includes("lock.acquire"), "composing takes no lock; main() takes it for run");
  await ports.close();
  assert.deepEqual(fakes.closes(), ["lock.close", "mongo.close", "sql.end"]);

  const init = new Fakes();
  await (await connectPorts(INIT, init.parts())).close();
  assert.ok(init.calls.includes("query"), "init applies the bridge's schema");
});
