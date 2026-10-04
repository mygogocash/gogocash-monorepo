// The delta rebuild against a real stream (#3020 S4; plan §7.1, "Missing
// post-image"). On a collection without changeStreamPreAndPostImages, every
// update arrives without a post-image; the bridge rebuilds it from the
// raw.docs base (or the group's own earlier image) and the server's
// updateDescription, then checks it against the source's document at the
// group's clusterTime. Each test captures the stream through the Grouper,
// applies every group with the real applier (and the real snapshot read) on
// in-process PGlite, and compares the rebuilt raw.docs bytes with a raw find
// of the final document, byte for byte. Every document is synthetic; nothing
// here prints a value.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { BSON, Decimal128, Double, Long, type Db, type Document, type UpdateFilter } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { createApplier, HaltError, type ApplyOutcome } from "../../src/apply/applier.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, rs0Test, type Rs0 } from "./harness.ts";

const COLL = "delta_plain";

/** A fresh PGlite store, initialised at `startAt`; closed by the caller. */
async function store(startAt: OplogTs): Promise<{ sql: SqlClient; close: () => Promise<void> }> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt, t0: startAt });
  return { sql, close: () => db.close() };
}

/** The base document: nested objects, arrays, a dotted and a numeric field name, and exact numeric types. */
function baseDoc(id: string): Document {
  return {
    _id: id,
    a: 1,
    s: "first",
    o: { p: 1, q: { r: 2 }, "0": "zero" },
    arr: [1, 2, 3, 4, 5],
    docs: [{ k: 1 }, { k: 2 }],
    n: Long.fromString("9007199254740993"),
    m: Decimal128.fromString("-0.00"),
    d: new Double(-0),
    tail: true,
  };
}

/** Update shapes the rebuild reproduces exactly, each its own group. */
type Update = UpdateFilter<Document> | Document[];

// Typed as plain documents: the driver's PushOperator typing refuses a $push
// on an untyped Document schema.
const UPDATES: ReadonlyArray<Document | Document[]> = [
  { $set: { s: "second" } },
  { $set: { added: "appended" } },
  { $unset: { a: "" } },
  { $set: { "o.q.r": 3, "o.added": 4 } },
  { $set: { "arr.1": 20 } },
  { $push: { arr: 6 } },
  { $set: { "docs.1.k": 3 } },
  { $set: { o2: { fresh: { deep: [1, { x: 2 }] } } } },
  { $inc: { n: Long.fromNumber(1) } },
  { $set: { m: Decimal128.fromString("1.10") } },
  { $rename: { s: "s_renamed" } },
  // Shorten, then set the next index: a truncation and an updated field in
  // one description (mongod 8.0.28 reports newSize 3, then arr.2).
  [{ $set: { arr: { $concatArrays: [{ $slice: ["$arr", 2] }, ["x"]] } } }],
  // A pipeline that only shortens an array: a truncation alone.
  [{ $set: { arr: { $slice: ["$arr", 2] } } }],
  // A $push with $slice: the server reports the whole array as set.
  { $push: { docs: { $each: [{ k: 9 }], $slice: -2 } } },
  // A numeric field name under a document: reported through disambiguatedPaths.
  { $set: { "o.0": "zero-updated" } },
  // A dotted field name, set through $setField: reported through disambiguatedPaths.
  [{ $replaceWith: { $setField: { field: "dotted.name", input: "$$ROOT", value: 7 } } }],
  [{ $replaceWith: { $setField: { field: "dotted.name", input: "$$ROOT", value: 8 } } }],
  { $set: { tail: false, d: new Double(1.5) } },
];

async function rawDocOf(sql: SqlClient, ns: string, id: string): Promise<Uint8Array | undefined> {
  const { rows } = await sql.query<{ doc: Uint8Array }>("SELECT doc FROM raw.docs WHERE ns = $1::text AND id = $2::bytea", [
    ns,
    new Uint8Array(BSON.serialize({ _id: id })),
  ]);
  return rows[0] === undefined ? undefined : new Uint8Array(rows[0].doc);
}

async function sourceBytes(db: Db, id: string): Promise<Uint8Array> {
  const raw = await db.collection(COLL).findOne({ _id: id as never }, { raw: true });
  assert.ok(raw, "the source document exists");
  return new Uint8Array(raw as unknown as Uint8Array);
}

function sameBytes(actual: Uint8Array | undefined, expected: Uint8Array, label: string): void {
  assert.ok(actual !== undefined, `${label}: no raw.docs row`);
  // Compared as bytes; a mismatch reports lengths only, never a value.
  assert.ok(Buffer.from(actual).equals(Buffer.from(expected)), `${label}: rebuilt bytes differ (${actual.length} vs ${expected.length})`);
}

/** The bridge's applier, with the real source check against `db`. */
const applierOf = (sql: SqlClient, db: Db) =>
  createApplier({ sql, registry: createTransformRegistry(), images: createSnapshotImageReader(db) });

async function applyAll(sql: SqlClient, db: Db, groups: readonly TxnGroup[]): Promise<ApplyOutcome[]> {
  const applier = applierOf(sql, db);
  const outcomes: ApplyOutcome[] = [];
  for (const group of groups) outcomes.push(await applier.apply(group));
  return outcomes;
}

async function streamOf(db: Db, begin: OplogTs, endId: string): Promise<TxnGroup[]> {
  const { groups } = await capture(db, { kind: "archive", startAt: begin }, (seen) => hasMarker(seen, db, endId));
  return groups;
}

async function setUp(rs: Rs0, prefix: string): Promise<Db> {
  const db = rs.database(prefix);
  await rs.createCollection(db, COLL, { images: false });
  await rs.createCollection(db, "_markers");
  return db;
}

rs0Test("each update shape is rebuilt from the raw.docs base to the source's exact bytes", async (rs) => {
  const db = await setUp(rs, "delta");
  const coll = db.collection(COLL);
  const begin = await marker(db);
  await coll.insertOne(baseDoc("k1"));
  for (const update of UPDATES) await coll.updateOne({ _id: "k1" as never }, update as Update);
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);
  const ns = `${db.databaseName}.${COLL}`;

  // Every update is its own group, with no image and a chain from raw.docs.
  const updates = groups.filter((group) => group.results.some((result) => result.ns === ns && result.kind === "image-missing"));
  assert.equal(updates.length, UPDATES.length, "one image-missing group per update");
  const seen = { removed: 0, truncated: 0, disambiguated: 0 };
  for (const group of updates) {
    const [result] = group.results;
    assert.ok(result?.kind === "image-missing" && result.rebuild, "a rebuild chain is attached");
    assert.equal(result.rebuild.base, null, "the base is the raw.docs row");
    assert.equal(result.rebuild.deltas.length, 1);
    assert.deepEqual(group.opCounts, [{ ns, op: "update", events: 1 }]);
    const description = BSON.deserialize(result.rebuild.deltas[0]!);
    if (description.removedFields?.length > 0) seen.removed += 1;
    if (description.truncatedArrays?.length > 0) seen.truncated += 1;
    // mongod 8.0 sends disambiguatedPaths on every description, empty unless a path needs it.
    if (Object.keys(description.disambiguatedPaths ?? {}).length > 0) seen.disambiguated += 1;
  }
  // The shapes really reached every part of the description, not just updatedFields.
  assert.ok(seen.removed >= 2, "$unset and $rename report removedFields");
  assert.ok(seen.truncated >= 2, "the shortening pipelines report truncatedArrays");
  assert.ok(seen.disambiguated >= 2, "the numeric and dotted field names report disambiguatedPaths");

  const { sql, close } = await store(begin.at);
  try {
    const outcomes = await applyAll(sql, db, groups);
    assert.equal(outcomes.filter((outcome) => outcome.rebuilt.includes(ns)).length, UPDATES.length);
    sameBytes(await rawDocOf(sql, ns, "k1"), await sourceBytes(db, "k1"), "after every update");

    const rebuilds = await sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.image_rebuilds WHERE ns = $1::text", [ns]);
    assert.equal(rebuilds.rows[0]!.n, BigInt(UPDATES.length));
    const counts = await sql.query<{ op: string; events: bigint }>(
      "SELECT op, events FROM sync.stream_counts WHERE ns = $1::text ORDER BY op",
      [ns],
    );
    assert.deepEqual(
      counts.rows.map((row) => [row.op, row.events]),
      [
        ["insert", 1n],
        ["update", BigInt(UPDATES.length)],
      ],
    );
  } finally {
    await close();
  }
});

rs0Test("each intermediate image matches the source after the update that produced it", async (rs) => {
  // Applying group by group and checking after each pins every shape on its
  // own, so a wrong rebuild names the shape that broke it.
  const db = await setUp(rs, "delta_step");
  const coll = db.collection(COLL);
  const ns = `${db.databaseName}.${COLL}`;
  const begin = await marker(db);
  await coll.insertOne(baseDoc("k2"));
  const expected: Uint8Array[] = [];
  for (const update of UPDATES) {
    await coll.updateOne({ _id: "k2" as never }, update as Update);
    expected.push(await sourceBytes(db, "k2"));
  }
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);
  const { sql, close } = await store(begin.at);
  try {
    const applier = applierOf(sql, db);
    let step = 0;
    for (const group of groups) {
      const outcome = await applier.apply(group);
      if (!outcome.rebuilt.includes(ns)) continue;
      sameBytes(await rawDocOf(sql, ns, "k2"), expected[step]!, `update shape ${step}`);
      step += 1;
    }
    assert.equal(step, UPDATES.length);
  } finally {
    await close();
  }
});

rs0Test("in one transaction the insert's image is the base, then every update applies in stream order", async (rs) => {
  const db = await setUp(rs, "delta_txn");
  const coll = db.collection(COLL);
  const ns = `${db.databaseName}.${COLL}`;
  const begin = await marker(db);
  const session = rs.client.startSession();
  try {
    session.startTransaction({ writeConcern: { w: "majority" } });
    await coll.insertOne(baseDoc("k3"), { session });
    for (const update of UPDATES.slice(0, 11)) await coll.updateOne({ _id: "k3" as never }, update as Update, { session });
    await session.commitTransaction();
  } finally {
    await session.endSession();
  }
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);
  const txn = groups.filter((group) => group.results.some((result) => result.ns === ns));
  assert.equal(txn.length, 1, "the transaction is one group");
  const [result] = txn[0]!.results;
  assert.ok(result?.kind === "image-missing" && result.rebuild, "the last update has no image and a chain");
  assert.ok(result.rebuild.base !== null, "the base is the insert's image from the same group");
  assert.equal(result.rebuild.deltas.length, 11);
  assert.deepEqual(txn[0]!.opCounts, [
    { ns, op: "insert", events: 1 },
    { ns, op: "update", events: 11 },
  ]);

  // No raw.docs row exists before the group: the group's own base is enough.
  const { sql, close } = await store(begin.at);
  try {
    const outcomes = await applyAll(sql, db, groups);
    assert.ok(outcomes.some((outcome) => outcome.rebuilt.includes(ns)));
    sameBytes(await rawDocOf(sql, ns, "k3"), await sourceBytes(db, "k3"), "after the transaction");
  } finally {
    await close();
  }
});

rs0Test("a pipeline that moves a field reads as an in-place set; the source check halts instead of writing the old order", async (rs) => {
  // mongod 8.0.28 logs the move as an insert ('i') in its oplog diff, which
  // appends the field, but the change stream reports it in updatedFields
  // exactly as an in-place $set. The rebuild therefore keeps the field where
  // it was; only the source read at the group's clusterTime can tell.
  const db = await setUp(rs, "delta_move");
  const coll = db.collection(COLL);
  const ns = `${db.databaseName}.${COLL}`;
  const begin = await marker(db);
  await coll.insertOne({ _id: "k5" as never, a: 1, b: 2, c: 3 });
  await coll.updateOne({ _id: "k5" as never }, [{ $unset: "a" }, { $set: { a: 5 } }]);
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);

  const moved = groups.find((group) => group.results.some((result) => result.ns === ns && result.kind === "image-missing"));
  const [result] = moved?.results ?? [];
  assert.ok(result?.kind === "image-missing" && result.rebuild, "the move has no image and a chain");
  const description = BSON.deserialize(result.rebuild.deltas[0]!);
  assert.deepEqual(Object.keys(description.updatedFields), ["a"], "reported like an in-place set");
  assert.deepEqual(description.removedFields, []);
  assert.deepEqual(Object.keys(BSON.deserialize(await sourceBytes(db, "k5"))), ["_id", "b", "c", "a"], "the source appended it");

  const { sql, close } = await store(begin.at);
  try {
    const applier = applierOf(sql, db);
    let halted: unknown = null;
    for (const group of groups) {
      try {
        await applier.apply(group);
      } catch (error) {
        halted = error;
        break;
      }
    }
    assert.ok(halted instanceof HaltError, "the inexact rebuild halts");
    assert.equal(halted.code, "image-rebuild-mismatch");
    assert.equal(halted.ns, ns);
    sameBytes(await rawDocOf(sql, ns, "k5"), new Uint8Array(BSON.serialize({ _id: "k5", a: 1, b: 2, c: 3 })), "the pre-halt image");
    const rebuilds = await sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.image_rebuilds");
    assert.equal(rebuilds.rows[0]!.n, 0n);
  } finally {
    await close();
  }
});

rs0Test("a raw.docs base whose order is not the source's is never carried forward: the next rebuild halts", async (rs) => {
  // A pipeline replacement that does not put _id first: the event's
  // fullDocument keeps the pipeline's order while the server stores _id
  // first. The upsert path writes the event's image as it came (a separate
  // issue); the rebuild that uses that row as its base must not carry the
  // difference into the next image.
  const db = await setUp(rs, "delta_order");
  const coll = db.collection(COLL);
  const ns = `${db.databaseName}.${COLL}`;
  const begin = await marker(db);
  await coll.insertOne({ _id: "k6" as never, a: 1, b: 2, c: 3 });
  await coll.updateOne({ _id: "k6" as never }, [{ $replaceWith: { b: "$b", _id: "$_id", a: "$a", c: "$c" } }]);
  await coll.updateOne({ _id: "k6" as never }, { $set: { c: 4 } });
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);
  assert.deepEqual(Object.keys(BSON.deserialize(await sourceBytes(db, "k6"))), ["_id", "b", "a", "c"], "the server stores _id first");

  const { sql, close } = await store(begin.at);
  try {
    const applier = applierOf(sql, db);
    let halted: unknown = null;
    for (const group of groups) {
      try {
        await applier.apply(group);
      } catch (error) {
        halted = error;
        break;
      }
    }
    assert.ok(halted instanceof HaltError, "the rebuild over a base in another order halts");
    assert.equal(halted.code, "image-rebuild-mismatch");
    assert.equal(halted.ns, ns);
    const rebuilds = await sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.image_rebuilds");
    assert.equal(rebuilds.rows[0]!.n, 0n);
  } finally {
    await close();
  }
});

rs0Test("an update the description cannot reproduce (a padded array set) halts and writes nothing", async (rs) => {
  const db = await setUp(rs, "delta_gap");
  const coll = db.collection(COLL);
  const ns = `${db.databaseName}.${COLL}`;
  const begin = await marker(db);
  await coll.insertOne({ _id: "k4" as never, arr: [1, 2, 3] });
  // The server pads indexes 3 and 4 with nulls and reports only arr.5.
  await coll.updateOne({ _id: "k4" as never }, { $set: { "arr.5": 9 } });
  const end = await endMarker(db);
  const groups = await streamOf(db, begin.at, end.id);
  const { sql, close } = await store(begin.at);
  try {
    const applier = applierOf(sql, db);
    let halted: unknown = null;
    for (const group of groups) {
      try {
        await applier.apply(group);
      } catch (error) {
        halted = error;
        break;
      }
    }
    assert.ok(halted instanceof HaltError, "the gap halts");
    assert.equal(halted.code, "image-rebuild-array-gap");
    assert.equal(halted.ns, ns);
    // The insert's image is what raw.docs holds: the halted group rolled back.
    const stored = await rawDocOf(sql, ns, "k4");
    sameBytes(stored, new Uint8Array(BSON.serialize({ _id: "k4", arr: [1, 2, 3] })), "the pre-halt image");
    const rebuilds = await sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.image_rebuilds");
    assert.equal(rebuilds.rows[0]!.n, 0n);
  } finally {
    await close();
  }
});
