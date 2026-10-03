import assert from "node:assert/strict";

import { Binary, type Db, type Document } from "mongodb";

import { walkDocument } from "../../../../packages/data-model/src/bson-walk.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { STREAM_OPTIONS, openChangeStream } from "../../src/capture/stream.ts";
import { capture, endMarker, hasMarker, keyIs, marker, rs0Test } from "./harness.ts";

const MiB = 1024 * 1024;

/** The upsert results for documents of `coll`, in stream order. */
function upserts(groups: readonly TxnGroup[], db: Db, coll: string) {
  const ns = `${db.databaseName}.${coll}`;
  return groups.flatMap((group) => group.results.filter((result) => result.ns === ns));
}

rs0Test("the server accepts the exact watch options, with the split stage last", async (rs) => {
  const db = rs.database("options");
  await rs.createCollection(db, "c");
  const begin = await marker(db);
  const iterator = openChangeStream(db, { kind: "archive", startAt: begin.at }, { batchSize: 10 })[Symbol.asyncIterator]();
  try {
    const first = await iterator.next();
    assert.equal(first.done, false, "the aggregate was accepted");
    // While the generator is suspended the cursor is idle, so the server
    // reports the pipeline it is running.
    const ops = await rs.client
      .db("admin")
      .aggregate([{ $currentOp: { idleCursors: true, localOps: true } }])
      .toArray();
    const mine = ops.filter(
      (op) =>
        op.type === "idleCursor" &&
        op.cursor?.originatingCommand?.aggregate === 1 &&
        op.cursor?.originatingCommand?.$db === db.databaseName,
    );
    assert.equal(mine.length, 1, "exactly one idle change-stream cursor on the test database");
    const pipeline = mine[0]!.cursor.originatingCommand.pipeline as Document[];
    assert.equal(pipeline.length, 2);
    const stage = pipeline[0]!.$changeStream as Document;
    assert.deepEqual(Object.keys(stage), [...Object.keys(STREAM_OPTIONS), "startAtOperationTime"]);
    for (const [name, value] of Object.entries(STREAM_OPTIONS)) assert.equal(stage[name], value, name);
    assert.deepEqual(pipeline.at(-1), { $changeStreamSplitLargeEvent: {} });
  } finally {
    await iterator.return?.();
  }
});

rs0Test("byte-exact: a document inserted from a Map with keys b, 2, 1 arrives as the stored bytes", async (rs) => {
  const db = rs.database("bytes");
  await rs.createCollection(db, "c");
  const begin = await marker(db);
  const image = new Map<string, unknown>([
    ["_id", "byte-exact"],
    ["b", 1],
    ["2", 2],
    ["1", 3],
  ]);
  await db.command({ insert: "c", documents: [image] });
  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id));

  const [result, ...rest] = upserts(groups, db, "c");
  assert.deepEqual(rest, []);
  assert.ok(result?.kind === "upsert");
  assert.ok(keyIs(result.documentKey, "byte-exact"));
  const [stored] = (await db.collection("c").find({ _id: "byte-exact" as never }, { raw: true }).toArray()) as unknown as Buffer[];
  assert.ok(stored);
  assert.ok(Buffer.from(result.postImage).equals(stored), "fullDocument bytes equal the stored bytes");
  const decoder = new TextDecoder();
  const names = walkDocument(result.postImage).map((el) =>
    decoder.decode(result.postImage.subarray(el.nameStart, el.nameEnd)),
  );
  assert.deepEqual(names, ["_id", "b", "2", "1"], "stored name order survives capture");
});

rs0Test("an event over 16 MiB arrives as fragments and reassembles byte-exact", async (rs) => {
  const db = rs.database("split");
  await rs.createCollection(db, "c");
  await db.collection("c").insertOne({ _id: "big" as never, blob: new Binary(Buffer.alloc(9 * MiB, 0x61)) });
  const begin = await marker(db);
  // updatedFields (9 MiB) plus the post-image (9 MiB) exceed 16 MiB.
  await db.collection("c").updateOne({ _id: "big" as never }, { $set: { blob: new Binary(Buffer.alloc(9 * MiB, 0x62)) } });
  const end = await endMarker(db);
  const { groups, batches } = await capture(
    db,
    { kind: "archive", startAt: begin.at },
    (seen) => hasMarker(seen, db, end.id),
    { batchSize: 4 },
  );

  const fragments = batches.flatMap((batch) => batch.events.map((raw) => decodeEvent(raw))).filter((event) => event.split !== null);
  assert.ok(fragments.length >= 2, "the update arrived split");
  assert.equal(fragments[0]!.ns, `${db.databaseName}.c`);
  assert.equal(fragments.at(-1)!.ns, null, "a later fragment carries no ns (probe 4)");

  const [result, ...rest] = upserts(groups, db, "c");
  assert.deepEqual(rest, []);
  assert.ok(result?.kind === "upsert");
  const [stored] = (await db.collection("c").find({ _id: "big" as never }, { raw: true }).toArray()) as unknown as Buffer[];
  assert.ok(stored && Buffer.from(result.postImage).equals(stored), "the reassembled post-image equals the stored bytes");
  const updateGroup = groups.find((group) => group.results.includes(result))!;
  assert.ok(Buffer.from(updateGroup.resumeToken).equals(Buffer.from(fragments.at(-1)!.token)), "the token is the last fragment's _id");
});

rs0Test("resume with startAfter the k-th token gives event k+1 next, with no duplicate and no gap", async (rs) => {
  const db = rs.database("resume");
  await rs.createCollection(db, "c");
  const begin = await marker(db);
  const ids = [0, 1, 2, 3, 4, 5].map((n) => `r-${n}`);
  for (const id of ids) await db.collection("c").insertOne({ _id: id as never });
  const end = await endMarker(db);

  const all = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id));
  const ns = `${db.databaseName}.c`;
  const docGroups = all.groups.filter((group) => group.results.some((result) => result.ns === ns));
  assert.equal(docGroups.length, ids.length, "one group per single-document insert");
  const idOf = (group: TxnGroup): string => ids.find((id) => keyIs(group.results[0]!.documentKey, id))!;
  assert.deepEqual(docGroups.map(idOf), ids);

  for (const k of [0, 2, 4]) {
    const resumed = await capture(db, { kind: "resume", token: docGroups[k]!.resumeToken }, (seen) =>
      hasMarker(seen, db, end.id),
    );
    const after = resumed.groups.filter((group) => group.results.some((result) => result.ns === ns)).map(idOf);
    assert.deepEqual(after, ids.slice(k + 1), `after token ${k}`);
  }
});
