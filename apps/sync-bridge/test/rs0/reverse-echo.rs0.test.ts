// The keyed paths hash against a real mongod 8.0.28 replica set (#3016 V4a):
// each write goes through the production writer
// (src/reverse/mongo-writer.ts), built by projectOp exactly as a consumer
// batch builds it, and its change event is read through the production
// stream (src/capture/stream.ts, fullDocument: whenAvailable) and decoder.
// The hash of the write and the hash of the event's post-image, or of its
// delete, must be equal for every group the write covers, and an explicit
// null must hash apart from an $unset.
//
// Each test has its own Mongo database (dropped with the suite). The key and
// every value are synthetic; nothing here prints a value or a hash.

import assert from "node:assert/strict";

import { BSON, Decimal128, Double, Int32, Long, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent, type DecodedEvent } from "../../src/capture/decode.ts";
import { openChangeStream } from "../../src/capture/stream.ts";
import { createPathsHasher, type EchoSource, type EchoTarget } from "../../src/reverse/echo/paths-hash.ts";
import { createMongoReverseTarget } from "../../src/reverse/mongo-writer.ts";
import { projectOp, type MongoOp } from "../../src/reverse/project.ts";
import { ACCOUNTS_PATHS, ID_A, ID_B, oid } from "../support/reverse-consumer-suite.ts";
import { SYNTHETIC_KEY } from "../support/reverse-echo-suite.ts";
import { keyIs, marker, rs0Test } from "./harness.ts";

const TIMEOUT_MS = 30_000;
const hasher = createPathsHasher(SYNTHETIC_KEY);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Every event on `ns` from `start` until the marker `endId`, in stream order. */
async function eventsOf(db: Db, start: OplogTs, ns: string, endId: string): Promise<DecodedEvent[]> {
  const events: DecodedEvent[] = [];
  const markers = `${db.databaseName}._markers`;
  const deadline = Date.now() + 60_000;
  for await (const batch of openChangeStream(db, { kind: "archive", startAt: start }, { batchSize: 100, maxAwaitTimeMS: 200 })) {
    for (const raw of batch.events) {
      const event = decodeEvent(raw);
      if (event.ns === ns) events.push(event);
      // Returning ends the stream, which kills its cursor.
      if (event.ns === markers && event.documentKey !== null && keyIs(event.documentKey, endId)) return events;
    }
    assert.ok(Date.now() < deadline, "the end marker did not arrive in time");
  }
  assert.fail("the stream ended before the end marker");
}

/** A document as a codec returns it, in field order. */
const doc = (id: string, fields: readonly (readonly [string, unknown])[]) =>
  new Map<string, unknown>([["_id", oid(id)], ...fields]);

/** The consumer's write for `fields` of `id`: over `paths`, or a replace with "all". */
function opOf(ns: string, id: string, fields: readonly (readonly [string, unknown])[], paths: readonly string[] | "all"): MongoOp {
  return projectOp({ ns, key: oid(id), bytes: BSON.serialize(doc(id, fields)), paths });
}

const deleteOf = (ns: string, id: string): MongoOp => projectOp({ ns, key: oid(id), bytes: null, paths: [] });

/** The event's side: its post-image, or a delete. */
function sourceOf(event: DecodedEvent): EchoSource {
  if (event.operationType === "delete") return { kind: "delete" };
  assert.ok(event.fullDocument !== null, `a ${event.operationType} event carries its post-image`);
  return { kind: "post-image", bytes: event.fullDocument };
}

rs0Test("rs0: a write's paths hash equals its change event's, for upsert, update, replace and delete; null and $unset differ", async (rs) => {
  const db = rs.database("echo");
  await rs.createCollection(db, "accounts");
  const ns = `${db.databaseName}.accounts`;
  const accounts = db.collection<Document>("accounts");
  // A holds a Mongo-owned field the partial writes must keep.
  await accounts.insertOne({ _id: oid(ID_A), mongoOnly: "kept" }, { writeConcern: { w: "majority" } });
  const target = createMongoReverseTarget(rs.client, { timeoutMS: TIMEOUT_MS });
  const profile = ACCOUNTS_PATHS.profile!;
  const all = Object.keys(ACCOUNTS_PATHS);

  const writes: { readonly op: MongoOp; readonly groups: readonly string[]; readonly id: string }[] = [
    // An upsert of a document Mongo does not hold yet.
    {
      id: ID_B,
      groups: ["profile"],
      op: opOf(
        ns,
        ID_B,
        [
          ["displayName", "Synthetic B"],
          ["email", "b@example.invalid"],
          ["prefs", { theme: "dark", n: new Int32(3) }],
          ["tags", ["x"]],
        ],
        profile,
      ),
    },
    // A partial update with an explicit null, wrapped numbers and a -0.
    {
      id: ID_A,
      groups: ["profile"],
      op: opOf(
        ns,
        ID_A,
        [
          ["displayName", "Synthetic A"],
          ["email", null],
          ["tags", [new Int32(1), new Double(-0), Long.fromNumber(7)]],
        ],
        profile,
      ),
    },
    // The same, with the email removed instead of null.
    {
      id: ID_A,
      groups: ["profile"],
      op: opOf(
        ns,
        ID_A,
        [
          ["displayName", "Synthetic A"],
          ["tags", [new Int32(1), new Double(-0), Long.fromNumber(7)]],
        ],
        profile,
      ),
    },
    // A replace: every group PG-owned.
    {
      id: ID_A,
      groups: all,
      op: opOf(
        ns,
        ID_A,
        [
          ["tier", "gold"],
          ["balance", Decimal128.fromString("12.50")],
          ["score", new Double(-0)],
          ["displayName", "Synthetic A2"],
          ["email", "a@example.invalid"],
          ["prefs", { b: new Int32(2), a: new Int32(1) }],
          ["links", ["https://example.invalid/a"]],
        ],
        "all",
      ),
    },
    { id: ID_B, groups: all, op: deleteOf(ns, ID_B) },
  ];

  const start = (await marker(db)).at;
  for (const [i, { op }] of writes.entries()) {
    await target.write(op);
    // The same update again changes nothing, so Mongo writes no oplog entry
    // and the stream carries no event for it: such a write is never echoed.
    if (i === 2) await target.write(op);
  }
  const end = await marker(db);
  const events = await eventsOf(db, start, ns, end.id);

  assert.deepEqual(
    events.map((event) => event.operationType),
    ["insert", "update", "update", "replace", "delete"],
  );
  assert.equal(writes[0]!.op.kind, "update");
  assert.equal(writes[3]!.op.kind, "replace");

  const hashes: string[][] = [];
  for (const [i, { op, groups, id }] of writes.entries()) {
    const event = events[i]!;
    assert.ok(event.documentKey !== null && Buffer.from(event.documentKey).equals(BSON.serialize({ _id: oid(id) })));
    const row: string[] = [];
    for (const group of groups) {
      const echoTarget: EchoTarget = { ns, docId: id, group, paths: ACCOUNTS_PATHS[group]! };
      const written = hex(hasher.hash(echoTarget, { kind: "op", op }));
      const seen = hex(hasher.hash(echoTarget, sourceOf(event)));
      assert.equal(seen, written, `write ${i} (${op.kind}), group ${group}: the echo hashes as the write`);
      row.push(written);
    }
    hashes.push(row);
  }
  // An explicit null and an $unset of the same field differ, on the write and on the echo.
  assert.notEqual(hashes[1]![0], hashes[2]![0]);

  // The partial writes' post-images held the Mongo-owned field, outside the
  // group's paths; the replace removed it.
  for (const i of [1, 2]) assert.ok(Object.hasOwn(BSON.deserialize(events[i]!.fullDocument!), "mongoOnly"));
  assert.ok(!Object.hasOwn(BSON.deserialize(events[3]!.fullDocument!), "mongoOnly"));
  assert.equal(await accounts.countDocuments({ _id: oid(ID_B) }), 0);
});
