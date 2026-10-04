// The source checks on a real server (#3020; plan §7): the startup assertion
// that every contracted collection exists, through the real pre-open check
// and through main() with the real ports (src/connect.ts) on a throwaway rs0
// and an in-process PGlite. Every value is synthetic.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts, type ConnectParts } from "../../src/connect.ts";
import { EXIT, main, type Alert, type Ports } from "../../src/main.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { marker, rs0Test, type Rs0 } from "./harness.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

/** Never connected: the targets below hand the bridge PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

interface Harness {
  /** Runs main() once with `argv`; `override` adjusts the composed ports. */
  run(argv: readonly string[], override?: (ports: BridgePorts) => Partial<BridgePorts>): Promise<number>;
  readonly alerts: Alert[];
  output(): string;
  readonly pg: PGlite;
}

/** main() with the real ports on `db`, PGlite for Postgres, and the contracted list `contracted`. */
function harness(rs: Rs0, db: Db, startAt: OplogTs, parts: Partial<Pick<ConnectParts, "contracted" | "now">> = {}): Harness {
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  const alerts: Alert[] = [];
  let output = "";
  const meta = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 1, first_ts: startAt, last_ts: startAt } });
  const now = parts.now ?? (() => new Date());
  return {
    pg,
    alerts,
    output: () => output,
    run: (argv, override) =>
      main<StreamBatch, TxnGroup>(argv, {
        env: { SYNC_BRIDGE_MONGO_URI: `mongodb://${authorityOf(rs)}/${db.databaseName}?directConnection=true`, SYNC_BRIDGE_PG_URL: PG_URL },
        stdout: { write: (chunk: string) => (output += chunk) },
        stderr: { write: (chunk: string) => (output += chunk) },
        readFile: async () => meta,
        now,
        connect: async (config) => {
          const ports: BridgePorts = await connectPorts(config, {
            registry: () => testRegistry(),
            targets: (target) => ({
              mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
              // PGlite outlives each run; the test closes it.
              sql: { ...sql, end: async () => undefined },
              lock: pgliteWriterLock(pg),
            }),
            now,
            ...(parts.contracted === undefined ? {} : { contracted: parts.contracted }),
          });
          return { ...ports, ...override?.(ports) };
        },
        alerts: { send: async (alert) => void alerts.push(alert) },
      }),
  };
}

rs0Test("the pre-open check counts the contracted collections a real database lacks; a view of the name does not count", async (rs) => {
  const db = rs.database("checks_contracted");
  await rs.createCollection(db, "present");
  await db.createCollection("shadowed", { viewOn: "present", pipeline: [] });
  const resume = { kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) } as const;
  const contracted = { database: db.databaseName, collections: ["present", "absent_a", "absent_b", "shadowed"] };

  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { contracted }), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 3,
  });
  await db.collection("shadowed").drop();
  for (const name of ["absent_a", "absent_b", "shadowed"]) await rs.createCollection(db, name);
  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { contracted }), { ok: true });
});

rs0Test("run exits 4 with CONTRACTED_COLLECTION_MISSING through the real ports, and clear-halt clears it once they exist", async (rs) => {
  const db = rs.database("checks_contracted_run");
  await rs.createCollection(db, "_markers");
  await rs.createCollection(db, "widgets");
  // Throwaway set only: a numeric expiry, so clear-halt's archive-start check can pass.
  await rs.setImageExpiry(3600);
  const startAt = (await marker(db)).at;
  const contracted = ["widgets", "gadgets", "gizmos"];
  const h = harness(rs, db, startAt, { contracted: (database) => (database === db.databaseName ? contracted : []) });
  try {
    assert.equal(await h.run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, h.output());
    // The composed pre-open check, with its default 24 h margin: the
    // collections are checked before the windows, so a set minutes old
    // still reports them first.
    assert.equal(await h.run(["run"]), EXIT.HALTED, h.output());
    assert.match(h.output(), /pre-open check failed \(CONTRACTED_COLLECTION_MISSING\): 2 contracted collections are missing; marked HALTED and opened no stream/);
    for (const name of ["gadgets", "gizmos"]) assert.ok(!h.output().includes(name), `the output names no collection (${name})`);
    assert.deepEqual(h.alerts, [{ kind: "halt", code: "CONTRACTED_COLLECTION_MISSING", ns: null }]);
    const store = createCheckpointStore(pgliteSqlClient(h.pg));
    assert.equal((await store.load())?.state, "HALTED");
    assert.equal((await store.loadControl())?.haltKind, "pre-open");

    for (const name of ["gadgets", "gizmos"]) await rs.createCollection(db, name);
    const clear = ["clear-halt", "--reason", "CONTRACTED_COLLECTION_MISSING", "--operator", "kunanon", "--environment", "preview"];
    // Margin 0: a set minutes old holds no 24 h of oplog before the archive start.
    const clearHalt = await h.run(clear, () => ({
      preOpen: (start, options) =>
        preOpenCheck(rs.client, start, new Date(), {
          marginSeconds: 0,
          resumeAt: options?.resumeAt ?? null,
          contracted: { database: db.databaseName, collections: contracted },
        }),
    }));
    assert.equal(clearHalt, EXIT.OK, h.output());
    assert.match(h.output(), /probe skipped/);
    assert.equal((await store.load())?.state, "STREAMING");
  } finally {
    await h.pg.close();
  }
});
