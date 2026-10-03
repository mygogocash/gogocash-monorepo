import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Int32, ObjectId } from "bson";

import { BsonWalkError } from "../../../packages/data-model/src/bson-walk.ts";
import { documentKeyOf, keyHex } from "../src/compare/key.ts";
import { KeyDigestSet } from "../src/compare/key-digests.ts";
import { doc, double, int32, objectId, str, sub } from "./support/archives.ts";

const OID = Uint8Array.from([0x65, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7]);

const same = (a: Uint8Array | null, b: Uint8Array) => {
  assert.ok(a !== null, "a key was expected");
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
};

test("an ObjectId _id gives the bytes of BSON.serialize({_id})", () => {
  const raw = doc(int32("n", 1), objectId("_id", OID), str("name", "x"));
  same(
    documentKeyOf(raw),
    BSON.serialize({ _id: new ObjectId(Buffer.from(OID)) }),
  );
});

test("a string _id gives the bytes of BSON.serialize({_id})", () => {
  same(
    documentKeyOf(doc(str("_id", "order-17"), int32("n", 1))),
    BSON.serialize({ _id: "order-17" }),
  );
});

test("an int32 _id gives the bytes of BSON.serialize({_id})", () => {
  same(
    documentKeyOf(doc(int32("_id", 42))),
    BSON.serialize({ _id: new Int32(42) }),
  );
});

test("an embedded-document _id gives the bytes of BSON.serialize({_id})", () => {
  const raw = doc(sub("_id", str("a", "x"), int32("b", 2)), int32("n", 1));
  same(
    documentKeyOf(raw),
    BSON.serialize({ _id: { a: "x", b: new Int32(2) } }),
  );
});

test("is null for a document without an _id", () => {
  assert.equal(documentKeyOf(doc(int32("n", 1))), null);
});

test("copies the value bytes verbatim, never re-encoding them", () => {
  // A Double 5.0 _id: a re-encode through JS numbers would give Int32 5.
  const raw = doc(double("_id", 5));
  const key = documentKeyOf(raw);
  assert.ok(key !== null);
  assert.equal(key[4], 0x01);
  same(key, doc(double("_id", 5)));
  // Only the first top-level _id counts.
  same(
    documentKeyOf(doc(int32("_id", 1), int32("_id", 2))),
    doc(int32("_id", 1)),
  );
});

test("throws a BsonWalkError on a malformed document", () => {
  const raw = doc(int32("_id", 1));
  const truncated = raw.subarray(0, raw.length - 2);
  assert.throws(() => documentKeyOf(truncated), BsonWalkError);
});

test("keyHex is the lower-case hex of the key bytes", () => {
  assert.equal(keyHex(Uint8Array.from([0x0a, 0xff])), "0aff");
});

test("KeyDigestSet finds every added key after sealing and no other", () => {
  const set = new KeyDigestSet();
  const keys = Array.from({ length: 300 }, (_, n) => doc(int32("_id", n)));
  for (const key of keys) set.add(key);
  assert.equal(set.size, 300);
  assert.throws(() => set.has(keys[0]!), /key-digests-not-sealed/);
  set.seal();
  for (const key of keys) assert.equal(set.has(key), true);
  assert.equal(set.has(doc(int32("_id", 300))), false);
  assert.equal(set.has(doc(str("_id", "0"))), false);
  assert.throws(() => set.add(keys[0]!), /key-digests-sealed/);
});

test("an empty KeyDigestSet holds nothing", () => {
  const set = new KeyDigestSet();
  set.seal();
  assert.equal(set.has(doc(int32("_id", 1))), false);
});
