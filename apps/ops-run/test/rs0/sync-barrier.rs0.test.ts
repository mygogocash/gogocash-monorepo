// The sync barrier (#3016) on a real replica set: the CLI path (main(), the
// real registry and connectMongo) writes one {_id, at} barrier whose printed
// operationTime is the ts of its own oplog entry, which is the clusterTime of
// the change event the forward bridge mirrors and the barrier wait compares
// (apps/sync-bridge/src/flip/barrier.ts). A missing sync_barrier refuses
// before any write, and a stale digest writes nothing.
//
// The last test needs an auth-enabled mongod, so it reuses the G6 harness
// (scripts/migration/test/rs0/g6-auth-harness.mjs, loaded only when it runs)
// and is gated like the G6 suite: skipped without G6_MONGOD_BIN, a failure
// without it under G6_REQUIRE_MONGO=1. As a user holding only the generated
// ops_barrier role, the step plans, applies and verifies with no code 13, and
// that user is refused, with code 13, every other write and a read of
// sync_barrier. Everything here is synthetic.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";

import type { Db, MongoClient } from "mongodb";

import { EXIT, main, type Deps } from "../../src/main.ts";
import { registry } from "../../src/steps/index.ts";
import { listedDatabaseName } from "../../src/target.ts";
import type { DatabaseName, OpsConnection } from "../../src/types.ts";
import { APPLY, DRY, digestOf, openRs0, rs0Test } from "./harness.ts";

const ledgerCheck = (await import(new URL("../../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

const BARRIER_ID = /^applied: barrier_id (barrier-\d{8}T\d{6}Z-[0-9a-f]{8})$/m;
const OPERATION_TIME = /^applied: operation_time Timestamp\((\d+), (\d+)\)$/m;

async function collectionNames(db: Db): Promise<string[]> {
  return (await db.listCollections({}, { nameOnly: true }).toArray()).map((info) => info.name).sort();
}

rs0Test("sync-barrier on rs0: a confirmed apply writes one {_id, at} barrier, and the printed operationTime is its oplog entry's ts", async () => {
  const rs0 = await openRs0("opsrun_barrier");
  try {
    await rs0.db.createCollection("sync_barrier", { changeStreamPreAndPostImages: { enabled: true } });
    const dry = await rs0.run(["sync-barrier", ...DRY]);
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    assert.match(dry.stdout, /"collection_exists": true/);
    assert.match(dry.stdout, /"replica_set": true/);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");

    const applied = await rs0.run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["insert"]);
    const id = BARRIER_ID.exec(applied.stdout)?.[1];
    const time = OPERATION_TIME.exec(applied.stdout);
    assert.ok(id !== undefined && time !== null, applied.stdout);

    const docs = await rs0.db.collection<{ _id: string; at: Date }>("sync_barrier").find({}).toArray();
    assert.equal(docs.length, 1);
    assert.deepEqual(Object.keys(docs[0]!).sort(), ["_id", "at"]);
    assert.equal(docs[0]!._id, id);
    assert.ok(docs[0]!.at instanceof Date);

    // The insert's own oplog entry: its ts is the clusterTime of the change
    // event the bridge mirrors, so it is what the barrier wait compares.
    const entry = await rs0.client
      .db("local")
      .collection("oplog.rs")
      .findOne({ ns: `${rs0.database}.sync_barrier`, op: "i", "o._id": id }, { projection: { _id: 0, ts: 1 } });
    const ts = entry?.ts as { t: number; i: number } | undefined;
    assert.ok(ts, "the barrier has an oplog entry");
    assert.deepEqual({ t: ts.t, i: ts.i }, { t: Number(time[1]), i: Number(time[2]) });

    const draft = applied.stdout.slice(applied.stdout.indexOf("---\n"));
    assert.match(draft, /^post_counts: \{"barrier_documents_inserted":1\}$/m);
    assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  } finally {
    await rs0.close();
  }
});

rs0Test("sync-barrier on rs0: a missing sync_barrier refuses before any write and is not created; a stale digest writes nothing", async () => {
  const rs0 = await openRs0("opsrun_barrier_refuse");
  try {
    await rs0.db.createCollection("users");
    const missing = await rs0.run(["sync-barrier", ...DRY]);
    assert.equal(missing.code, EXIT.OK, missing.stderr);
    assert.match(missing.stdout, /"collection_exists": false/);
    const stale = digestOf(missing.stdout);

    const refused = await rs0.run(["sync-barrier", ...APPLY, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.UNEXPECTED, refused.stderr);
    assert.match(refused.stderr, /apply failed after 0 write commands: SyncBarrierRefusal \(CollectionMissing\)\. Nothing was written/);
    assert.deepEqual(rs0.writesSent(), []);
    assert.deepEqual(await collectionNames(rs0.db), ["users"], "the refusal created no sync_barrier");

    await rs0.db.createCollection("sync_barrier", { changeStreamPreAndPostImages: { enabled: true } });
    const mismatch = await rs0.run(["sync-barrier", ...APPLY, "--confirm-plan-digest", stale]);
    assert.equal(mismatch.code, EXIT.DIGEST_MISMATCH, mismatch.stderr);
    assert.deepEqual(rs0.writesSent(), []);
    assert.equal(await rs0.db.collection("sync_barrier").countDocuments(), 0);
  } finally {
    await rs0.close();
  }
});

// ---------------------------------------------------------------- as ops_barrier, with auth

const G6_MONGOD = process.env.G6_MONGOD_BIN;
const G6_REQUIRED = process.env.G6_REQUIRE_MONGO === "1";
const DATABASE = "barrier_auth";

interface AuthRs0 {
  port: number;
  admin: MongoClient;
  createRoleUser(role: string): Promise<{ user: string; client: MongoClient }>;
  leaks(text: string): boolean;
  stop(): Promise<void>;
}

interface G6Harness {
  startAuthRs0(options: { mongodBin: string }): Promise<AuthRs0>;
  applyRolePlan(admin: MongoClient, plan: unknown): Promise<Array<{ role: string; outcome: string }>>;
}

interface RolePlan {
  roles: Array<{ role: string; privileges: unknown[] }>;
}

/** Registered like the G6 suite's tests: run with G6_MONGOD_BIN, a failure without it under G6_REQUIRE_MONGO=1, else skipped. */
function authTest(name: string, body: (t: TestContext) => Promise<void>): void {
  if (G6_MONGOD) {
    test(name, { timeout: 180_000 }, body);
  } else if (G6_REQUIRED) {
    test(name, () => assert.fail("G6_REQUIRE_MONGO=1 but G6_MONGOD_BIN is not set."));
  } else {
    test(name, { skip: "G6_MONGOD_BIN is not set" }, () => {});
  }
}

/** main() as bin/ops-run.ts runs it, over a client already authenticated as the role's user. */
async function runAs(client: MongoClient, port: number, argv: string[]) {
  const handles: Record<string, Db> = {
    target: client.db(DATABASE),
    admin: client.db("admin"),
    local: client.db("local"),
    config: client.db("config"),
  };
  const connection: OpsConnection = {
    command: async (database: DatabaseName, doc) => {
      const listed = listedDatabaseName(database);
      if (listed !== null) return client.db(listed).command(doc);
      return handles[database]!.command(doc);
    },
    // The suite closes the client.
    close: async () => undefined,
  };
  let stdout = "";
  let stderr = "";
  const deps: Deps = {
    connect: async () => connection,
    g4: { newestScheduledPass: async () => ({ runId: "rs0-drill-1", finishedAt: new Date(Date.now() - 60_000) }) },
    now: () => new Date(),
    // Parsed for the fingerprint and database only; the client above is already connected.
    env: { OPS_RUN_MONGO_URI: `mongodb://127.0.0.1:${port}/${DATABASE}?directConnection=true` },
    steps: registry,
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr };
}

const isUnauthorized = (error: unknown) => {
  assert.equal((error as { code?: unknown }).code, 13, `expected code 13, got ${(error as { code?: unknown }).code}`);
  return true;
};

authTest("sync-barrier as the generated ops_barrier role on an auth-enabled mongod: no code 13 for the step, code 13 for every other write and for a read", async (t) => {
  const harness = (await import(new URL("../../../../scripts/migration/test/rs0/g6-auth-harness.mjs", import.meta.url).href)) as G6Harness;
  const { buildRolePlan } = (await import(new URL("../../../../scripts/migration/lib/g6-roles.mjs", import.meta.url).href)) as {
    buildRolePlan(writerMap: unknown, options: { database: string }): RolePlan;
  };
  const writerMap = JSON.parse(
    readFileSync(new URL("../../../../scripts/migration/test/fixtures/g6-writer-map.synthetic.json", import.meta.url), "utf8"),
  ) as unknown;
  const env = await harness.startAuthRs0({ mongodBin: G6_MONGOD! });
  try {
    const plan = buildRolePlan(writerMap, { database: DATABASE });
    // The generator's role, not a hand-written one: insert on sync_barrier and nothing else.
    assert.deepEqual(plan.roles.find(({ role }) => role === "ops_barrier")?.privileges, [
      { resource: { db: DATABASE, collection: "sync_barrier" }, actions: ["insert"] },
    ]);
    await harness.applyRolePlan(env.admin, plan);
    const seeded = env.admin.db(DATABASE);
    await seeded.createCollection("sync_barrier", { changeStreamPreAndPostImages: { enabled: true } });
    await seeded.collection("users").insertOne({ synthetic: true });

    const { client } = await env.createRoleUser("ops_barrier");
    const dry = await runAs(client, env.port, ["sync-barrier", ...DRY]);
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    assert.match(dry.stdout, /"collection_exists": true/, "authorizedCollections lists sync_barrier for ops_barrier");
    const applied = await runAs(client, env.port, ["sync-barrier", ...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    const id = BARRIER_ID.exec(applied.stdout)?.[1];
    assert.ok(id !== undefined && OPERATION_TIME.test(applied.stdout), applied.stdout);
    assert.equal(env.leaks(`${dry.stdout}${dry.stderr}${applied.stdout}${applied.stderr}`), false);
    assert.deepEqual(await seeded.collection("sync_barrier").find({}, { projection: { _id: 1 } }).toArray(), [{ _id: id }]);

    // Everything else is refused by the server with code 13.
    const own = client.db(DATABASE);
    const barriers = own.collection<{ _id: string }>("sync_barrier");
    await assert.rejects(own.collection("users").insertOne({ synthetic: true }), isUnauthorized);
    await assert.rejects(own.collection("offers").insertOne({ synthetic: true }), isUnauthorized);
    await assert.rejects(barriers.updateOne({ _id: id }, { $set: { touched: true } }), isUnauthorized);
    await assert.rejects(barriers.deleteOne({ _id: id }), isUnauthorized);
    await assert.rejects(barriers.find({}).toArray(), isUnauthorized);
    assert.equal(await seeded.collection("users").countDocuments(), 1);
    t.diagnostic("ops_barrier: sync-barrier dry-run and apply exit 0; 5 other writes and reads refused with code 13");
  } finally {
    await env.stop();
  }
});
