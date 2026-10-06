import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Binary, Long, type ClientSession, type Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import { Grouper, type TxnGroup } from "../../src/capture/grouper.ts";
import { openChangeStream, type StreamBatch } from "../../src/capture/stream.ts";
import { capture, endMarker, hasMarker, keyIs, marker, rs0Test, type Rs0 } from "./harness.ts";

const MiB = 1024 * 1024;

/** Runs `body` as one committed transaction; returns its lsid and txnNumber. */
async function transaction(rs: Rs0, body: (session: ClientSession) => Promise<void>): Promise<{ lsid: Binary; txnNumber: number }> {
  const session = rs.client.startSession();
  try {
    session.startTransaction({ writeConcern: { w: "majority" } });
    await body(session);
    await session.commitTransaction();
    return { lsid: session.id!.id as Binary, txnNumber: session.serverSession!.txnNumber };
  } finally {
    await session.endSession();
  }
}

function groupsOf(groups: readonly TxnGroup[], db: Db, coll: string): TxnGroup[] {
  const ns = `${db.databaseName}.${coll}`;
  return groups.filter((group) => group.results.some((result) => result.ns === ns));
}

rs0Test("a 12-event transaction read with batchSize 3 gives exactly 1 group", async (rs) => {
  const db = rs.database("txn12");
  await rs.createCollection(db, "c");
  await rs.createCollection(db, "_markers");
  const begin = await marker(db);
  await transaction(rs, async (session) => {
    for (let k = 0; k < 12; k += 1) await db.collection("c").insertOne({ _id: `t-${k}` as never, k }, { session });
  });
  const end = await endMarker(db);
  const { groups, batches } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    batchSize: 3,
  });

  const txn = groupsOf(groups, db, "c");
  assert.equal(txn.length, 1);
  assert.equal(txn[0]!.eventCount, 12);
  assert.equal(txn[0]!.results.length, 12);
  const carrying = batches.filter((batch) => batch.events.some((raw) => decodeEvent(raw).lsidKey !== null));
  assert.ok(carrying.length >= 4, "the transaction really crossed getMore boundaries");
});

rs0Test("after a transaction with no further writes, an empty getMore's PBRT closes the group", async (rs) => {
  const db = rs.database("pbrt");
  await rs.createCollection(db, "c");
  const before = await marker(db);
  await transaction(rs, async (session) => {
    for (let k = 0; k < 6; k += 1) await db.collection("c").insertOne({ _id: `p-${k}` as never }, { session });
  });
  // Start one tick after the marker: the stream holds the 6 events only, so
  // batchSize 3 ends a batch exactly on the transaction's last event.
  const grouper = new Grouper();
  const seen: Array<{ batch: StreamBatch; closed: TxnGroup[] }> = [];
  const deadline = Date.now() + 60_000;
  for await (const batch of openChangeStream(
    db,
    { kind: "archive", startAt: { t: before.at.t, i: before.at.i + 1 } },
    { batchSize: 3, maxAwaitTimeMS: 200 },
  )) {
    const closed = grouper.push(batch);
    seen.push({ batch, closed });
    if (closed.length > 0) break;
    assert.ok(Date.now() < deadline, "no group closed before the deadline");
  }
  const last = seen.at(-1)!;
  assert.equal(last.closed.length, 1);
  assert.equal(last.closed[0]!.eventCount, 6);
  assert.equal(last.batch.events.length, 0, "the closing batch was an empty getMore");
  const full = seen.filter(({ batch }) => batch.events.length > 0);
  assert.ok(full.length >= 2, "the events arrived over at least two batches");
  for (const { batch, closed } of full) {
    assert.deepEqual(closed, [], "no batch carrying events closed the group");
    const lastId = decodeEvent(batch.events.at(-1)!).token;
    assert.ok(batch.postBatchResumeToken && Buffer.from(batch.postBatchResumeToken).equals(Buffer.from(lastId)));
  }
});

rs0Test("a 500-document insertMany gives 1 clusterTime group", async (rs) => {
  const db = rs.database("many");
  await rs.createCollection(db, "c");
  const begin = await marker(db);
  await db.collection("c").insertMany(Array.from({ length: 500 }, (_, k) => ({ _id: `m-${k}` as never, k })));
  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    batchSize: 100,
  });
  const many = groupsOf(groups, db, "c");
  assert.equal(many.length, 1);
  assert.equal(many[0]!.eventCount, 500);
  assert.equal(many[0]!.results.length, 500);
});

rs0Test("T0 straddle: a transaction whose first oplog entry is T0 comes back whole; one with max <= T0 is skipped", async (rs) => {
  const db = rs.database("straddle");
  await rs.createCollection(db, "c");
  await rs.createCollection(db, "_markers");
  const begin = await marker(db);
  await transaction(rs, async (session) => {
    for (const id of ["s-0", "s-1"]) await db.collection("c").insertOne({ _id: id as never }, { session });
  });
  const big = await transaction(rs, async (session) => {
    for (const id of ["b-0", "b-1", "b-2"]) {
      await db.collection("c").insertOne({ _id: id as never, blob: new Binary(randomBytes(6 * MiB)) }, { session });
    }
  });
  const entries = await rs.client
    .db("local")
    .collection("oplog.rs")
    .find({ "lsid.id": big.lsid, txnNumber: Long.fromNumber(big.txnNumber) }, { projection: { ts: 1, "o.partialTxn": 1 } })
    .sort({ $natural: 1 })
    .toArray();
  assert.ok(entries.length >= 2, "the 18 MiB transaction spans at least 2 oplog entries");
  assert.equal(entries[0]!.o?.partialTxn, true, "its first entry is a partialTxn entry");
  const t0: OplogTs = { t: entries[0]!.ts.t, i: entries[0]!.ts.i };
  const end = await endMarker(db);

  const grouper = new Grouper({ t0 });
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    grouper,
    batchSize: 2,
  });
  const kept = groupsOf(groups, db, "c");
  assert.equal(kept.length, 1, "only the straddling transaction is applied");
  assert.equal(kept[0]!.eventCount, 3, "the straddling transaction comes back whole");
  assert.deepEqual(
    kept[0]!.results.map((result) => ["b-0", "b-1", "b-2"].find((id) => keyIs(result.documentKey, id))),
    ["b-0", "b-1", "b-2"],
  );
  assert.ok(kept[0]!.results.every((result) => result.kind === "upsert"));
  // The begin marker and the small transaction both end at or before T0.
  assert.equal(grouper.skippedGroups, 2);
});

rs0Test("an update on a collection without images gives image-missing", async (rs) => {
  const db = rs.database("noimages");
  await rs.createCollection(db, "plain", { images: false });
  await db.collection("plain").insertOne({ _id: "x" as never, n: 1 });
  const begin = await marker(db);
  await db.collection("plain").updateOne({ _id: "x" as never }, { $set: { n: 2 } });
  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id));
  const plain = groupsOf(groups, db, "plain");
  assert.equal(plain.length, 1);
  assert.deepEqual(
    plain[0]!.results.map((result) => result.kind),
    ["image-missing"],
  );
  // S4: the result carries its rebuild chain, from the raw.docs base (the
  // insert came before the stream start) through the one update description.
  const [missing] = plain[0]!.results;
  assert.ok(missing?.kind === "image-missing" && missing.rebuild, "a rebuild chain is attached");
  assert.equal(missing.rebuild.base, null);
  assert.equal(missing.rebuild.deltas.length, 1);
  assert.deepEqual(plain[0]!.opCounts, [{ ns: `${db.databaseName}.plain`, op: "update", events: 1 }]);
});
