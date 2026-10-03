import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Binary, Long, Timestamp } from "mongodb";

import { decodeEvent } from "../src/capture/decode.ts";
import {
  LSID_HEX,
  assertBytes,
  assertCaptureError,
  doc,
  docBytes,
  event,
  eventFields,
  fragment,
  idOf,
  keyBytes,
  raw,
  splitFragments,
  token,
  txnEvent,
  type Fields,
} from "./support/events.ts";

test("decode extracts every field a transaction update carries", () => {
  const bytes = txnEvent(7, 42, { op: "update", ct: [1_700_000_000, 9], db: "app", coll: "users", id: "u1", full: 3 });
  const decoded = decodeEvent(bytes);
  assertBytes(decoded.token, idOf(bytes), "token");
  assert.equal(decoded.operationType, "update");
  assert.deepEqual(decoded.clusterTime, { t: 1_700_000_000, i: 9 });
  assert.equal(decoded.ns, "app.users");
  assert.ok(decoded.lsidKey?.includes(LSID_HEX), "lsidKey is the hex of the raw lsid document");
  assert.equal(decoded.txnNumber, 42n);
  assertBytes(decoded.documentKey, keyBytes("u1"), "documentKey");
  assertBytes(decoded.fullDocument, docBytes("u1", 3), "fullDocument");
  assert.ok(decoded.updateDescription, "updateDescription is carried");
  assert.equal(decoded.split, null);
  assert.equal(decoded.size, bytes.length);
  assert.deepEqual(decoded.fields, [
    "_id",
    "operationType",
    "clusterTime",
    "wallTime",
    "lsid",
    "txnNumber",
    "ns",
    "documentKey",
    "updateDescription",
    "fullDocument",
  ]);
});

test("decode keeps the raw bytes of the token, documentKey and post-image exactly", () => {
  // Keys b, 2, 1: a plain object would reorder the integer-like names.
  const image = new Map<string, unknown>([
    ["_id", "k"],
    ["b", 1],
    ["2", new Long(2)],
    ["1", -0],
  ]);
  const bytes = raw([
    ["_id", new Map([["_data", "8263"]])],
    ["operationType", "insert"],
    ["clusterTime", new Timestamp({ t: 5, i: 6 })],
    ["ns", new Map([["db", "d"], ["coll", "c"]])],
    ["documentKey", new Map([["_id", "k"]])],
    ["fullDocument", image],
  ]);
  const decoded = decodeEvent(bytes);
  assertBytes(decoded.fullDocument, BSON.serialize(image), "fullDocument");
  assertBytes(decoded.token, BSON.serialize(new Map([["_data", "8263"]])), "token");
});

test("a BSON null fullDocument and an absent one both decode to null", () => {
  assert.equal(decodeEvent(event({ op: "update", full: null })).fullDocument, null);
  assert.equal(decodeEvent(event({ op: "delete" })).fullDocument, null);
});

test("a database-level ns decodes to the database name alone; no lsid gives null session fields", () => {
  const decoded = decodeEvent(event({ op: "dropDatabase", coll: null, id: null }));
  assert.equal(decoded.ns, "d");
  assert.equal(decoded.lsidKey, null);
  assert.equal(decoded.txnNumber, null);
  assert.equal(decoded.documentKey, null);
  assert.equal(decodeEvent(event({ op: "invalidate", noNs: true, id: null })).ns, null);
});

test("an int32 txnNumber decodes like an int64 one", () => {
  const fields = eventFields({ lsid: 1 });
  fields.splice(fields.findIndex(([name]) => name === "lsid") + 1, 0, ["txnNumber", 5]);
  assert.equal(decodeEvent(raw([["_id", token()], ...fields])).txnNumber, 5n);
});

test("split fragments decode their marker; later fragments carry no operationType, ns or clusterTime", () => {
  const [first, second] = splitFragments({ op: "update", id: "big" }, 2);
  const one = decodeEvent(first!);
  assert.deepEqual(one.split, { fragment: 1, of: 2 });
  assert.equal(one.operationType, "update");
  assert.equal(one.fullDocument, null);
  const two = decodeEvent(second!);
  assert.deepEqual(two.split, { fragment: 2, of: 2 });
  assert.equal(two.operationType, null);
  assert.equal(two.clusterTime, null);
  assert.equal(two.ns, null);
  assertBytes(two.fullDocument, docBytes("big"), "fullDocument");
});

const MALFORMED: Array<[string, () => Uint8Array]> = [
  ["bytes that are not a document", () => new Uint8Array([1, 2, 3])],
  ["a truncated document", () => event().subarray(0, 20)],
  [
    "trailing bytes after the document",
    () => {
      const bytes = event();
      const padded = new Uint8Array(bytes.length + 1);
      padded.set(bytes);
      return padded;
    },
  ],
  ["no _id", () => raw(eventFields())],
  ["an _id that is not a document", () => raw([["_id", "sentinel-id-77ab01-x"], ...eventFields()])],
  ["a duplicate top-level name", () => appendElement(event(), [["operationType", "insert"]])],
  ["an operationType that is not a string", () => replace("operationType", 1)],
  ["a clusterTime that is not a timestamp", () => replace("clusterTime", new Date(0))],
  ["an ns that is not a document", () => replace("ns", "d.c")],
  ["an ns without db", () => replace("ns", new Map([["coll", "c"]]))],
  ["an ns whose coll is not a string", () => replace("ns", new Map<string, unknown>([["db", "d"], ["coll", 3]]))],
  ["a documentKey that is not a document", () => replace("documentKey", "sentinel-id-77ab01-x")],
  ["a fullDocument that is not a document or null", () => replace("fullDocument", "sentinel-value-3f9c2a")],
  ["an updateDescription that is not a document", () => replace("updateDescription", 1, { op: "update" })],
  ["an lsid without a txnNumber", () => raw([["_id", token()], ...eventFields({ lsid: 1 })])],
  ["a txnNumber without an lsid", () => raw([["_id", token()], ...eventFields(), ["txnNumber", new Long(1)]])],
  ["an lsid that is not a document", () => replace("lsid", new Binary(new Uint8Array(16), 4), { lsid: 1, txn: 1 })],
  ["a txnNumber that is not an integer", () => replace("txnNumber", 1.5, { lsid: 1, txn: 1 })],
  ["a splitEvent that is not a document", () => raw([["_id", token()], ["splitEvent", 1]])],
  ["a splitEvent with fragment 0", () => fragment(0, 2)],
  ["a splitEvent with of 0", () => fragment(1, 0)],
  ["a splitEvent missing of", () => raw([["_id", token()], ["splitEvent", new Map([["fragment", 1]])]])],
  ["a splitEvent fragment that is not an integer", () => raw([["_id", token()], ["splitEvent", new Map<string, unknown>([["fragment", "1"], ["of", 2]])]])],
  ["an operationType that is not valid UTF-8", () => invalidUtf8OperationType()],
];

function replace(name: string, value: unknown, spec = {}): Uint8Array {
  const fields: Fields = eventFields(spec).map(([field, current]) => [field, field === name ? value : current]);
  return raw([["_id", token()], ...fields]);
}

/**
 * `bytes` with the elements of `fields` appended. A Map cannot hold a name
 * twice, so a duplicate name is spliced in as raw element bytes.
 */
function appendElement(bytes: Uint8Array, fields: Fields): Uint8Array {
  const extra = raw(fields).subarray(4, -1);
  const out = new Uint8Array(bytes.length + extra.length);
  out.set(bytes.subarray(0, -1));
  out.set(extra, bytes.length - 1);
  out[out.length - 1] = 0;
  new DataView(out.buffer).setInt32(0, out.length, true);
  return out;
}

function invalidUtf8OperationType(): Uint8Array {
  const bytes = raw([["_id", token()], ["operationType", "inseré"], ["clusterTime", new Timestamp({ t: 1, i: 1 })]]);
  // "é" is 0xc3 0xa9 in UTF-8; 0xc3 0x28 is an invalid sequence of the same length.
  const at = Buffer.from(bytes).indexOf(Buffer.from([0xc3, 0xa9]));
  assert.ok(at > 0);
  bytes[at + 1] = 0x28;
  return bytes;
}

for (const [label, build] of MALFORMED) {
  test(`malformed-event: ${label}`, () => {
    assertCaptureError(() => decodeEvent(build()), "malformed-event");
  });
}

test("the post-image of an event built from doc() round-trips through decode", () => {
  const decoded = decodeEvent(event({ id: "z", full: 9 }));
  assert.deepEqual(BSON.deserialize(decoded.fullDocument!), Object.fromEntries(doc("z", 9)));
});
