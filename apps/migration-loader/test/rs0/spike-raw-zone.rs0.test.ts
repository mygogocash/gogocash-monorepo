// rs0 tier (#3019): the raw-zone spike harness replays a synthetic recorded
// day through the real bridge, end to end.
//
// Recording, on a disposable mongod (spike/raw-zone/mongod.ts):
//  1. the day's database (d4p_workload_raw_zone_spike) gets every code
//     contract's collection, empty, plus seed documents in spike_nonces (the
//     siwenonces contract under another name, so typed rows are derived),
//     spike_free (raw-only, every BSON type the tier needs) and
//     rate_limit_hits (made exclude-ephemeral here: written nowhere);
//  2. `mongodump --archive --gzip` of that database is the seed;
//  3. the day: this file's own writes (updates, a replace, deletes, an
//     unordered batch, a transaction, a collection created mid-day without
//     images), then scripts/migration/d4p-workload.mjs, which drives insert,
//     update, replace and delete on every code contract's collection;
//  4. `mongodump -d local -c oplog.rs --query` takes the slice after the seed
//     up to the workload's end marker (the workload drops its database after
//     that, which the slice leaves out).
//
// Replay: runRawZoneSpike restores the seed on a fresh mongod, replays the
// slice with `mongorestore --oplogReplay` while the bridge streams into a
// PGlite target, and reports. The tier then checks, against the live replay
// mongod at the last committed group, the e2e crash tier's assertion
// (apps/sync-bridge/test/e2e/harness.ts oracle): raw.docs bytes equal a raw
// snapshot find of every source document at that clusterTime; the typed rows
// match raw.docs; the excluded collection has no row. And the report must be
// a PASS raw-zone-spike/v1 with the latency percentiles and growth fields,
// value-free (no planted canary in the report or in any logged line).
//
// Outside the unit glob: it needs mongod 8.0.28, mongodump and mongorestore.
//   MIGRATION_LOADER_TEST_MONGOD=<mongod> MIGRATION_LOADER_TEST_MONGODUMP=<mongodump> \
//   MIGRATION_LOADER_TEST_MONGORESTORE=<mongorestore> MIGRATION_LOADER_REQUIRE_RS0=1 \
//     npm run test:rs0 -w @gogocash/migration-loader
// Without them the test skips; MIGRATION_LOADER_REQUIRE_RS0=1 fails instead.
// MIGRATION_LOADER_RS0_REPORT=<path> also writes the checked, value-free
// report there (mode 0600), as evidence of a run.
// Everything is synthetic; the temporary directory is removed at the end.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import {
  Binary,
  BSON,
  Decimal128,
  Double,
  Int32,
  Long,
  ObjectId,
  Timestamp,
  type Db,
  type Document,
} from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../../../sync-bridge/test/support/pglite.ts";
import { CODE_CONTRACTS, MARKERS, runRawZoneSpike, type SpikeView } from "../../spike/raw-zone/harness.ts";
import { runTool, startMongod } from "../../spike/raw-zone/mongod.ts";
import { assertSpikeReportValueFree, SPIKE_SCHEMA } from "../../spike/raw-zone/report.ts";

const env = process.env;
const MONGOD = env.MIGRATION_LOADER_TEST_MONGOD || undefined;
const MONGODUMP = env.MIGRATION_LOADER_TEST_MONGODUMP || undefined;
const MONGORESTORE = env.MIGRATION_LOADER_TEST_MONGORESTORE || undefined;
const REQUIRED = env.MIGRATION_LOADER_REQUIRE_RS0 === "1";
const REPORT_OUT = env.MIGRATION_LOADER_RS0_REPORT || undefined;

const ROOT = new URL("../../../../", import.meta.url);
const WORKLOAD = fileURLToPath(new URL("scripts/migration/d4p-workload.mjs", ROOT));
/** d4p-workload names its database d4p_workload_<run id>, and refuses a server holding any other. */
const RUN_ID = "raw-zone-spike";
const DB = "d4p_workload_raw_zone_spike";
/** The bridge's config reads this; the SQL itself goes to PGlite (as test/support/stage-child.ts does). */
const CONFIG_PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";
const CANARY = `rzs-canary-${randomBytes(4).toString("hex")}`;
const NONCES = "spike_nonces";
const FREE = "spike_free";
/** A code contract the schema allows as exclude-ephemeral (as the bridge's testRegistry() makes it). */
const EPHEMERAL = "rate_limit_hits";
const LATE = "spike_late";
const SEED_NONCES = 20;
const SEED_FREE = 30;
/**
 * The documents at the last group (rate_limit_hits aside): the seed's nonces
 * and free documents and the start marker; the day's +2 -1 nonces, +5 +1 -1
 * free documents and the late one; d4p-workload's start and end markers (its
 * own documents are all deleted); the harness's end marker.
 */
const FINAL_DOCUMENTS = SEED_NONCES + SEED_FREE + 1 + (2 - 1) + (5 + 1 - 1) + 1 + 2 + 1;

/** A document keyed by a string _id, as every raw-only collection here is. */
type Keyed = { _id: string } & Record<string, unknown>;

const oid = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** A siwenonces-shaped document in the contract's column order, so it binds without an envelope. */
function nonceDoc(n: number, nonce: string): Document {
  const createdAt = new Date(1_759_000_000_000 + n * 1000);
  return { _id: oid(n), __v: 0, address: `0x${CANARY}-${n}`, createdAt, nonce, updatedAt: new Date(createdAt.getTime() + 1) };
}

/** A raw-only document with the BSON types the raw zone must keep byte for byte. */
function freeDoc(n: number): Keyed {
  return {
    _id: `f-${n}`,
    n: new Int32(n),
    big: Long.fromNumber(n * 1_000_003),
    d: new Double(n + 0.5),
    neg: new Double(-0),
    dec: Decimal128.fromString(`${n}.10`),
    at: new Date(1_759_000_000_000 + n),
    bin: new Binary(Buffer.from([n, 1, 2, 3]), 4),
    nested: { s: `${CANARY}-${n}`, arr: [n, { k: n }] },
  };
}

/** The code contracts' collections: d4p-workload writes each of them. */
function codeCollections(): string[] {
  return readdirSync(CODE_CONTRACTS)
    .filter((file) => file.endsWith(".json"))
    .map((file) => (JSON.parse(readFileSync(join(CODE_CONTRACTS, file), "utf8")) as { namespace: { collection: string } }).namespace.collection)
    .sort();
}

/**
 * The tier's registry directory: siwenonces as spike_nonces (typed rows in
 * identity.spike_nonces) and an exclude-ephemeral rate_limit_hits. Every
 * other collection, the workload's included, is raw-only here: the workload
 * writes documents no real contract accepts.
 */
function writeContracts(dir: string): void {
  mkdirSync(dir, { mode: 0o700 });
  const siwe = JSON.parse(readFileSync(join(CODE_CONTRACTS, "siwenonces.json"), "utf8"));
  writeFileSync(join(dir, `${NONCES}.json`), JSON.stringify({ ...siwe, namespace: { ...siwe.namespace, collection: NONCES } }));
  writeFileSync(
    join(dir, `${EPHEMERAL}.json`),
    JSON.stringify({ ...siwe, namespace: { ...siwe.namespace, collection: EPHEMERAL }, collection_disposition: "exclude-ephemeral" }),
  );
}

/** Runs `node <script>` to its end with its output discarded; resolves its exit code. */
function runNode(script: string, args: readonly string[], extraEnv: Record<string, string>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...env, ...extraEnv }, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
}

/** The newest oplog entry's ts. */
async function lastOplogTs(db: Db): Promise<OplogTs> {
  const [entry] = await db.client.db("local").collection("oplog.rs").find({}, { sort: { $natural: -1 }, limit: 1, projection: { ts: 1 } }).toArray();
  const ts = entry?.ts as Timestamp | undefined;
  assert.ok(ts !== undefined, "the oplog has an entry");
  return { t: ts.high, i: ts.low };
}

const extTs = (ts: OplogTs) => ({ $timestamp: { t: ts.t, i: ts.i } });

interface Day {
  readonly seed: string;
  readonly oplog: string;
  /** spike_nonces ids the day wrote and did not delete: exactly the typed rows the bridge derives. */
  readonly typedIds: readonly string[];
  /** The code contracts' collections, which d4p-workload writes. */
  readonly workload: number;
  /** Operations in the slice: an applyOps entry (a transaction) counts each of its operations. */
  readonly operations: number;
  /** The database's collections at the last group. */
  readonly collections: number;
}

/** Records the synthetic day on its own mongod and returns the seed archive and the oplog slice. */
async function recordDay(tmp: string): Promise<Day> {
  const recorder = await startMongod({ binary: MONGOD!, dir: join(tmp, "recorder"), wiredTigerCacheGB: 0.25 });
  try {
    const db = recorder.client.db(DB);
    const workloadCollections = codeCollections();
    for (const name of workloadCollections) await db.createCollection(name);
    await db.collection(NONCES).insertMany(Array.from({ length: SEED_NONCES }, (_, k) => nonceDoc(k + 1, `nonce-${k + 1}`)));
    await db.collection<Keyed>(FREE).insertMany(Array.from({ length: SEED_FREE }, (_, k) => freeDoc(k + 1)));
    await db.collection<Keyed>(EPHEMERAL).insertMany([1, 2, 3].map((n) => ({ _id: `e-${n}`, hits: n })));

    const seed = join(tmp, "seed.archive.gz");
    const dumped = await runTool(MONGODUMP!, ["--uri", recorder.uri(), "--db", DB, `--archive=${seed}`, "--gzip", "--quiet"], "mongodump-not-found");
    assert.equal(dumped, 0, "mongodump of the seed exits 0");
    const afterSeed = await lastOplogTs(db);

    // The day, part 1: this file's own writes.
    const nonces = db.collection(NONCES);
    const free = db.collection<Keyed>(FREE);
    for (const n of [1, 2, 3]) await nonces.updateOne({ _id: oid(n) }, { $set: { nonce: `nonce-${n}-day`, updatedAt: new Date(1_759_100_000_000 + n) } });
    await nonces.replaceOne({ _id: oid(4) }, nonceDoc(4, "nonce-4-replaced"));
    await nonces.deleteOne({ _id: oid(5) });
    await nonces.insertOne(nonceDoc(101, "nonce-101"));
    await nonces.insertOne(nonceDoc(102, "nonce-102"));
    await free.updateMany({ _id: { $in: ["f-1", "f-2", "f-3"] } }, { $inc: { n: 100 } } as Document);
    await free.updateOne({ _id: "f-4" }, { $unset: { dec: "" }, $push: { "nested.arr": 99 } } as Document);
    await free.replaceOne({ _id: "f-5" }, { replaced: true, s: `${CANARY}-replaced` });
    await free.deleteOne({ _id: "f-6" });
    await free.insertMany([40, 41, 42, 43, 44].map((n) => freeDoc(n)), { ordered: false });
    const session = recorder.client.startSession();
    try {
      session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
      await free.updateOne({ _id: "f-7" }, { $set: { txn: true } }, { session });
      await nonces.updateOne({ _id: oid(6) }, { $set: { nonce: "nonce-6-txn" } }, { session });
      await free.insertOne(freeDoc(50), { session });
      await session.commitTransaction();
    } finally {
      await session.endSession();
    }
    await db.collection<Keyed>(EPHEMERAL).updateOne({ _id: "e-1" }, { $inc: { hits: 1 } } as Document);
    // Created mid-day, so the replay mongod has no images for it: its update is rebuilt from its delta.
    await db.collection<Keyed>(LATE).insertOne({ _id: "l-1", n: 1 });
    await db.collection<Keyed>(LATE).updateOne({ _id: "l-1" }, { $set: { s: `${CANARY}-late` } });

    // The day, part 2: insert, update, replace and delete on every code contract's collection.
    const workload = await runNode(WORKLOAD, ["--per-op", "1"], { WORKLOAD_MONGO_URI: recorder.uri(), WORKLOAD_RUN_ID: RUN_ID });
    assert.equal(workload, 0, "d4p-workload exits 0 (PASS)");

    // The slice ends at the workload's end marker; its database drop comes after it.
    const [end] = await recorder.client
      .db("local")
      .collection("oplog.rs")
      .find({ op: "i", ns: `${DB}._d4p_marker`, "o._id": { $regex: "^end-" } }, { projection: { ts: 1 } })
      .toArray();
    const endTs = end?.ts as Timestamp | undefined;
    assert.ok(endTs !== undefined, "the workload's end marker is in the oplog");
    const ns = { $regex: `^${DB}\\.` };
    const query = {
      ts: { $gt: extTs(afterSeed), $lte: extTs({ t: endTs.high, i: endTs.low }) },
      op: { $ne: "n" },
      $or: [{ ns }, { ns: "admin.$cmd", "o.applyOps.ns": ns }],
    };
    const out = join(tmp, "oplog-dump");
    const sliced = await runTool(
      MONGODUMP!,
      ["--uri", recorder.uri(), "--db", "local", "--collection", "oplog.rs", `--query=${JSON.stringify(query)}`, `--out=${out}`, "--quiet"],
      "mongodump-not-found",
    );
    assert.equal(sliced, 0, "mongodump of the oplog slice exits 0");
    const oplog = join(out, "local", "oplog.rs.bson");
    let operations = 0;
    const bytes = readFileSync(oplog);
    for (let at = 0; at < bytes.length; at += bytes.readInt32LE(at)) {
      const entry = BSON.deserialize(bytes.subarray(at, at + bytes.readInt32LE(at))) as { o?: { applyOps?: unknown[] } };
      operations += Array.isArray(entry.o?.applyOps) ? entry.o.applyOps.length : 1;
    }
    const typedIds = [1, 2, 3, 4, 6, 101, 102].map((n) => oid(n).toHexString()).sort();
    // At the last group: every code collection (rate_limit_hits among them), spike_nonces, spike_free,
    // the late one and the two marker collections.
    return {
      seed,
      oplog,
      typedIds,
      workload: workloadCollections.length,
      operations,
      collections: workloadCollections.length + 5,
    };
  } finally {
    await recorder.stop();
  }
}

/** The `cursor` of a raw find or getMore reply, its batch left as raw documents. */
function cursorOf(reply: unknown): { batch: Uint8Array[]; id: Long } {
  const raw = { fieldsAsRaw: { firstBatch: true, nextBatch: true }, promoteLongs: false } as const;
  const bytes = reply instanceof Uint8Array ? reply : (reply as { cursor?: unknown }).cursor;
  assert.ok(bytes instanceof Uint8Array, "a raw cursor reply");
  const parsed = BSON.deserialize(bytes, raw) as { cursor?: Document } & Document;
  const cursor = (reply instanceof Uint8Array ? parsed.cursor : parsed) as { firstBatch?: Uint8Array[]; nextBatch?: Uint8Array[]; id: Long };
  return { batch: cursor.firstBatch ?? cursor.nextBatch ?? [], id: cursor.id };
}

/** Every document of `coll` as the source held it at `at`: documentKey hex to raw bytes. */
async function sourceAt(db: Db, coll: string, at: OplogTs): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const session = db.client.startSession();
  const add = (batch: readonly Uint8Array[]) => {
    for (const doc of batch) {
      const bytes = new Uint8Array(doc);
      const { _id } = BSON.deserialize(bytes, { promoteValues: false }) as { _id: unknown };
      out.set(hex(BSON.serialize({ _id })), bytes);
    }
  };
  try {
    const readConcern = { level: "snapshot", atClusterTime: new Timestamp({ t: at.t, i: at.i }) };
    let cursor = cursorOf(await db.command({ find: coll, filter: {}, batchSize: 5000, readConcern }, { raw: true, session }));
    add(cursor.batch);
    while (!cursor.id.isZero()) {
      cursor = cursorOf(await db.command({ getMore: cursor.id, collection: coll, batchSize: 5000 }, { raw: true, session }));
      add(cursor.batch);
    }
  } finally {
    await session.endSession();
  }
  return out;
}

/** The e2e crash tier's assertion on the live replay mongod, at the last committed group. */
async function assertAtLastGroup({ db, sql, lastClusterTime }: SpikeView, day: Day): Promise<void> {
  assert.ok(lastClusterTime !== null, "the bridge committed at least one group");
  const prefix = `${db.databaseName}.`;
  const rows = (await sql.query<{ ns: string; id: Uint8Array; doc: Uint8Array; ct: bigint }>(
    "SELECT ns, id, doc, cluster_time AS ct FROM raw.docs ORDER BY ns, id",
  )).rows;
  const rawByNs = new Map<string, Map<string, { doc: Uint8Array; ct: bigint }>>();
  for (const row of rows) {
    let byId = rawByNs.get(row.ns);
    if (byId === undefined) rawByNs.set(row.ns, (byId = new Map()));
    byId.set(hex(row.id), { doc: row.doc, ct: row.ct });
  }
  const listed = await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray();
  const collections = listed.map((info) => info.name).filter((name) => !name.startsWith("system.")).sort();
  assert.equal(collections.length, day.collections, "the replay holds the day's collections");
  assert.ok(collections.includes(MARKERS) && collections.includes("_d4p_marker") && collections.includes(LATE));

  let compared = 0;
  let diffs = 0;
  let missing = 0;
  let extra = 0;
  for (const coll of collections) {
    const target = rawByNs.get(`${prefix}${coll}`) ?? new Map();
    rawByNs.delete(`${prefix}${coll}`);
    if (coll === EPHEMERAL) {
      assert.equal(target.size, 0, "the exclude-ephemeral collection is written nowhere");
      continue;
    }
    const source = await sourceAt(db, coll, lastClusterTime);
    for (const [id, doc] of source) {
      const mirrored = target.get(id);
      if (mirrored === undefined) {
        missing += 1;
        continue;
      }
      compared += 1;
      if (!Buffer.from(doc).equals(Buffer.from(mirrored.doc))) diffs += 1;
    }
    for (const id of target.keys()) if (!source.has(id)) extra += 1;
  }
  assert.deepEqual([...rawByNs.keys()], [], "raw.docs holds no namespace outside the day's collections");
  assert.deepEqual({ diffs, missing, extra }, { diffs: 0, missing: 0, extra: 0 }, "raw.docs equals the source at the last group");
  assert.equal(compared, FINAL_DOCUMENTS, "every document at the last group was compared");

  // The typed rows: one per spike_nonces document the day wrote, equal to its raw.docs row.
  const typed = (await sql.query<{ id: string; nonce: string; src: bigint }>(
    `SELECT id, nonce, _src_ts AS src FROM identity.${NONCES} ORDER BY id`,
  )).rows;
  assert.deepEqual(typed.map((row) => row.id), day.typedIds, "a typed row for each document the day wrote, and no other");
  const nonceRaw = new Map<string, { doc: Uint8Array; ct: bigint }>();
  for (const row of rows.filter((r) => r.ns === `${prefix}${NONCES}`)) {
    const { _id } = BSON.deserialize(row.doc) as { _id: ObjectId };
    nonceRaw.set(_id.toHexString(), { doc: row.doc, ct: row.ct });
  }
  for (const row of typed) {
    const raw = nonceRaw.get(row.id);
    assert.ok(raw !== undefined, "each typed row has its raw.docs row");
    assert.equal((BSON.deserialize(raw.doc) as { nonce: string }).nonce === row.nonce, true, "the typed nonce equals raw.docs");
    assert.equal(row.src, raw.ct, "the typed _src_ts equals the raw.docs cluster_time");
  }
}

const SKIP_REASON = "MIGRATION_LOADER_TEST_MONGOD, MIGRATION_LOADER_TEST_MONGODUMP and MIGRATION_LOADER_TEST_MONGORESTORE are not all set";

if (MONGOD === undefined || MONGODUMP === undefined || MONGORESTORE === undefined) {
  if (REQUIRED) {
    test("raw-zone spike: a recorded day replays through the bridge", () => {
      assert.fail(`MIGRATION_LOADER_REQUIRE_RS0=1 but ${SKIP_REASON}.`);
    });
  } else {
    test("raw-zone spike: a recorded day replays through the bridge", { skip: SKIP_REASON }, () => {});
  }
} else {
  test(
    "raw-zone spike: a synthetic day dumped and replayed leaves raw.docs equal to the source at the last group, and reports",
    // Generous: two mongods, two dumps, about a thousand groups on PGlite, on a loaded machine.
    { timeout: 900_000 },
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), "raw-zone-spike-rs0-"));
      const pg = new PGlite();
      try {
        const day = await recordDay(tmp);
        const contractsDir = join(tmp, "contracts");
        writeContracts(contractsDir);
        const lines: string[] = [];
        let inspected = false;
        const report = await runRawZoneSpike({
          seedArchive: day.seed,
          gzip: true,
          oplogFile: day.oplog,
          database: DB,
          contractsDir,
          mongod: MONGOD,
          mongorestore: MONGORESTORE,
          wiredTigerCacheGB: 0.25,
          tmpRoot: tmp,
          targets: {
            pgUrl: CONFIG_PG_URL,
            // main() ends each command's client; the one PGlite database outlives them.
            bridge: () => ({ sql: { ...pgliteSqlClient(pg), end: async () => undefined }, lock: pgliteWriterLock(pg) }),
            sql: pgliteSqlClient(pg),
          },
          log: (line) => lines.push(line),
          inspect: async (view) => {
            await assertAtLastGroup(view, day);
            inspected = true;
          },
        });
        const json = JSON.stringify(report);
        assert.equal(report.status, "PASS", `the spike passes (failure ${report.failure ?? "none"}, bridge ${report.bridge.state ?? "none"})`);
        assert.ok(inspected, "the tier's check ran against the live replay");
        assert.equal(report.schema, SPIKE_SCHEMA);
        assertSpikeReportValueFree(JSON.parse(json));

        // The latency percentiles: every replayed group, ordered.
        // Every workload write is its own group; a group never holds less than one replayed operation.
        assert.ok(
          report.groups >= 4 * day.workload && report.groups <= day.operations,
          `the replay applied one group per write at most (groups ${report.groups}, operations ${day.operations}, entries ${report.input.oplog_entries})`,
        );
        const { p50, p95, p99, max, mean } = report.apply_ms;
        assert.ok(p50 !== null && p95 !== null && p99 !== null && max !== null && mean !== null);
        assert.ok(p50 <= p95 && p95 <= p99 && p99 <= max, "p50 <= p95 <= p99 <= max");
        assert.equal(typeof report.apply_p99_under_1s, "boolean");

        // The growth fields.
        assert.ok(report.pg !== null);
        assert.ok(report.pg.wal_bytes > 0, "the replay wrote WAL");
        assert.ok(report.pg.raw_docs_bytes_after > 0);
        assert.equal(report.pg.database_size_delta, report.pg.database_size_after - report.pg.database_size_before);
        assert.equal(report.pg.wal_bytes_per_group, Math.round(report.pg.wal_bytes / report.groups));
        assert.deepEqual(report.backup_growth, { source: "planetscale-console-s8", bytes: null });

        assert.deepEqual(report.bridge, { init_exit: 0, run_exit: 0, state: "STREAMING", reason: null, end_reached: true });
        assert.ok(report.oracle !== null);
        assert.equal(report.oracle.collections, day.collections - 1, "every collection but the excluded one is compared");
        assert.deepEqual([report.oracle.diffs, report.oracle.missing, report.oracle.extra], [0, 0, 0]);
        assert.equal(report.oracle.compared, FINAL_DOCUMENTS);
        // The seed: the code collections but the excluded one, spike_nonces, spike_free and the start marker.
        assert.deepEqual(report.seed, { collections: day.collections - 3, documents: SEED_NONCES + SEED_FREE + 1 });
        assert.ok(report.input.oplog_entries > 4 * day.workload, "the slice holds the workload's writes");

        // Value-free: the planted canary is in no report field and no logged line.
        assert.ok(!json.includes(CANARY), "the report holds no document value");
        assert.ok(!lines.some((line) => line.includes(CANARY)), "no logged line holds a document value");
        if (REPORT_OUT !== undefined) writeFileSync(REPORT_OUT, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
      } finally {
        await pg.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );
}
