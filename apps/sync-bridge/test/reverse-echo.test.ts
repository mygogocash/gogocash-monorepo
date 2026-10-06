// The reverse mirror's echo matching (#3016 V4a): the keyed paths hash,
// which needs no database, and the write-ledger suite on PGlite, one fresh
// in-memory database per test. The pg tier runs the same suite on
// postgres:18; the rs0 tier compares the hash of a real write with that of
// its change event.
//
// Every key is synthetic; nothing here prints a value or a hash.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp, type Document } from "mongodb";

import { createDocRefHasher } from "../src/reverse/echo/ledger.ts";
import { createPathsHasher, EchoError, type EchoSource, type EchoTarget } from "../src/reverse/echo/paths-hash.ts";
import { projectOp, type MongoOp } from "../src/reverse/project.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_PATHS, ID_A, ID_B } from "./support/reverse-consumer-suite.ts";
import { ACCOUNTS_NS } from "./support/reverse-enqueue-suite.ts";
import { assertValueFree, PLANTED, reverseEchoSuite, SYNTHETIC_KEY } from "./support/reverse-echo-suite.ts";

reverseEchoSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { reverse: "echo_reverse", forward: "echo_forward" },
    close: () => db.close(),
  };
}, "pglite");

// ------------------------------------------------------------- the hasher

const ID = ObjectId.createFromHexString(ID_A);
const PROFILE = ACCOUNTS_PATHS.profile!;
const TARGET: EchoTarget = { ns: ACCOUNTS_NS, docId: ID_A, group: "profile", paths: PROFILE };
const hasher = createPathsHasher(SYNTHETIC_KEY);

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** The consumer's own write for `doc` over `paths`, built by projectOp exactly as a batch builds it. */
function opOf(doc: Map<string, unknown>, paths: readonly string[] | "all" = PROFILE): MongoOp {
  return projectOp({ ns: ACCOUNTS_NS, key: ID, bytes: BSON.serialize(doc), paths });
}

const image = (doc: Map<string, unknown> | Document): EchoSource => ({ kind: "post-image", bytes: BSON.serialize(doc) });
const fromOp = (op: MongoOp): EchoSource => ({ kind: "op", op });
const hashOf = (source: EchoSource, target: EchoTarget = TARGET) => hex(hasher.hash(target, source));

/** One BSON element's bytes (type, name, value), for documents BSON.serialize cannot build. */
function element(name: string, value: unknown): Uint8Array {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
}

/** A raw document of `elements` in order, duplicates allowed. */
function rawDocument(elements: readonly Uint8Array[]): Uint8Array {
  const length = 4 + elements.reduce((sum, el) => sum + el.length, 0) + 1;
  const out = new Uint8Array(length);
  new DataView(out.buffer).setInt32(0, length, true);
  let offset = 4;
  for (const el of elements) {
    out.set(el, offset);
    offset += el.length;
  }
  return out;
}

function throwsEcho(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof EchoError, `expected an EchoError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    assertValueFree(error);
    return true;
  });
}

test("hash: 32 bytes; a write and the post-image it leaves hash the same, whatever else the document holds", () => {
  const written = new Map<string, unknown>([
    ["_id", ID],
    ["displayName", "Synthetic A"],
    ["email", null],
    ["prefs", { theme: "dark", n: new Int32(3) }],
    ["tags", ["a", "b"]],
  ]);
  const op = opOf(written);
  assert.equal(op.kind, "update");
  assert.equal(hasher.hash(TARGET, fromOp(op)).length, 32);
  // Mongo keeps the other groups' fields and puts the set fields where it likes.
  const after = new Map<string, unknown>([
    ["_id", ID],
    ["tier", "gold"],
    ["tags", ["a", "b"]],
    ["prefs", { theme: "dark", n: new Int32(3) }],
    ["balance", Decimal128.fromString("1.50")],
    ["email", null],
    ["displayName", "Synthetic A"],
  ]);
  assert.equal(hashOf(image(after)), hashOf(fromOp(op)));
  // An upsert leaves only _id and the set fields.
  const upserted = new Map<string, unknown>([
    ["_id", ID],
    ["displayName", "Synthetic A"],
    ["email", null],
    ["prefs", { theme: "dark", n: new Int32(3) }],
    ["tags", ["a", "b"]],
  ]);
  assert.equal(hashOf(image(upserted)), hashOf(fromOp(op)));
  // A replace: each group hashes its own paths of the document.
  const whole = opOf(after, "all");
  assert.equal(whole.kind, "replace");
  assert.equal(hashOf(fromOp(whole)), hashOf(image(after)));
  const core: EchoTarget = { ...TARGET, group: "core", paths: ACCOUNTS_PATHS.core! };
  assert.equal(hashOf(fromOp(whole), core), hashOf(image(after), core));
  // A delete, as the consumer writes it and as the stream reports it.
  const gone = projectOp({ ns: ACCOUNTS_NS, key: ID, bytes: null, paths: [] });
  assert.equal(hashOf(fromOp(gone)), hashOf({ kind: "delete" }));
  assert.notEqual(hashOf({ kind: "delete" }), hashOf(image(new Map([["_id", ID]]))));
});

test("hash: an explicit null, a missing field and a deleted document all differ; so do BSON types and nested order", () => {
  const base = (email: unknown) =>
    new Map<string, unknown>([
      ["_id", ID],
      ["displayName", "Synthetic A"],
      ...(email === undefined ? [] : [["email", email] as const]),
    ]);
  const setNull = opOf(base(null));
  const unset = opOf(base(undefined));
  assert.deepEqual(setNull.kind === "update" && setNull.update.$set?.email, null);
  assert.ok(unset.kind === "update" && Object.hasOwn(unset.update.$unset!, "email"));
  const hashes = [hashOf(fromOp(setNull)), hashOf(fromOp(unset)), hashOf({ kind: "delete" })];
  assert.equal(new Set(hashes).size, 3);
  assert.equal(hashOf(image(base(null))), hashes[0]);
  assert.equal(hashOf(image(base(undefined))), hashes[1]);

  const typed = (value: unknown) => hashOf(image(new Map<string, unknown>([["_id", ID], ["prefs", value]])));
  const distinct = [
    typed(new Int32(1)),
    typed(new Double(1)),
    typed(Long.fromNumber(1)),
    typed(Decimal128.fromString("1")),
    typed(new Double(0)),
    typed(new Double(-0)),
    typed("1"),
    typed({ a: new Int32(1), b: new Int32(2) }),
    typed({ b: new Int32(2), a: new Int32(1) }),
  ];
  assert.equal(new Set(distinct).size, distinct.length);

  // Values whose bytes are equal and whose BSON types differ: only the type
  // byte tells them apart.
  const ms = 1_700_000_000_123;
  const sameBytes = [
    [typed(Long.fromNumber(0)), typed(new Double(0))],
    [typed(new Date(ms)), typed(Long.fromNumber(ms)), typed(new Timestamp(Long.fromNumber(ms)))],
    [typed(null), typed(new MinKey()), typed(new MaxKey())],
  ];
  for (const hashes of sameBytes) assert.equal(new Set(hashes).size, hashes.length);
});

test("hash: keyed and bound to its row; the order of the paths and fields outside the group do not matter", () => {
  const doc = new Map<string, unknown>([["_id", ID], ["displayName", "Synthetic A"], ["email", "a@example.invalid"]]);
  const one = hashOf(image(doc));
  assert.equal(hashOf(image(doc), { ...TARGET, paths: [...PROFILE].reverse() }), one);
  assert.equal(hashOf(image(new Map([...doc, ["tier", "gold"]]))), one);
  const others = [
    hex(createPathsHasher(new Uint8Array(32).fill(0x5b)).hash(TARGET, image(doc))),
    hashOf(image(doc), { ...TARGET, docId: "65d0000000000000000000b2" }),
    hashOf(image(doc), { ...TARGET, ns: "gogocash.other" }),
    hashOf(image(doc), { ...TARGET, group: "other" }),
    hashOf(image(doc), { ...TARGET, paths: [...PROFILE, "extra"] }),
  ];
  assert.equal(new Set([one, ...others]).size, others.length + 1);

  // The path names are in the MAC: two one-path groups over equal values differ.
  const alike = image(new Map<string, unknown>([["_id", ID], ["displayName", "Synthetic A"], ["email", "Synthetic A"]]));
  assert.notEqual(hashOf(alike, { ...TARGET, paths: ["displayName"] }), hashOf(alike, { ...TARGET, paths: ["email"] }));

  // A name that starts with a byte order mark is another field, never the
  // path: alone it leaves the path absent, and next to the path it is not a
  // second copy of it.
  const bare = new Map<string, unknown>([["_id", ID]]);
  const named = new Map<string, unknown>([["_id", ID], ["displayName", "Synthetic A"]]);
  assert.equal(hashOf(image(new Map([...bare, ["\uFEFFdisplayName", "Synthetic A"]]))), hashOf(image(bare)));
  assert.equal(hashOf(image(new Map([...named, ["\uFEFFdisplayName", "Synthetic B"]]))), hashOf(image(named)));

  // A boolean cannot be found by trying both values without the key.
  const flag = (value: boolean, key: Uint8Array) =>
    hex(createPathsHasher(key).hash({ ...TARGET, paths: ["tags"] }, image({ _id: ID, tags: value })));
  const other = new Uint8Array(32).fill(0x01);
  assert.notEqual(flag(true, SYNTHETIC_KEY), flag(true, other));
  assert.notEqual(flag(false, SYNTHETIC_KEY), flag(false, other));
  assert.notEqual(flag(true, SYNTHETIC_KEY), flag(false, SYNTHETIC_KEY));
});

test("hash: the key is at least 32 bytes and copied; refusals carry codes only", () => {
  for (const key of [new Uint8Array(31), "a".repeat(64), null, undefined, [1, 2, 3]]) {
    throwsEcho(() => createPathsHasher(key as Uint8Array), "key-invalid");
  }
  const key = new Uint8Array(32).fill(0x5a);
  const keyed = createPathsHasher(key);
  const doc = image({ _id: ID, displayName: "Synthetic A" });
  const before = hex(keyed.hash(TARGET, doc));
  key.fill(0);
  assert.equal(hex(keyed.hash(TARGET, doc)), before);
  assert.equal(hex(keyed.hash(TARGET, doc)), hashOf(doc));
});

test("docRef: 64 hex digits, keyed, bound to the namespace and the doc_id; the key is 32 bytes or more, copied", () => {
  const refs = createDocRefHasher(SYNTHETIC_KEY);
  const ref = refs.ref(ACCOUNTS_NS, ID_A);
  assert.match(ref, /^[0-9a-f]{64}$/);
  assert.equal(refs.ref(ACCOUNTS_NS, ID_A), ref);
  assert.equal(createDocRefHasher(new Uint8Array(32).fill(0x5a)).ref(ACCOUNTS_NS, ID_A), ref, "one key, one reference");
  assert.notEqual(createDocRefHasher(new Uint8Array(32).fill(0x5b)).ref(ACCOUNTS_NS, ID_A), ref);
  assert.notEqual(refs.ref("gogocash.other", ID_A), ref);
  assert.notEqual(refs.ref(ACCOUNTS_NS, ID_B), ref);
  // Length-prefixed: a character moved between the namespace and the doc_id is another reference.
  assert.notEqual(refs.ref("db.ab", "c"), refs.ref("db.a", "bc"));
  // Neither the key's text nor a bare HMAC of the doc_id, which another use of the key could produce.
  assert.ok(!ref.includes(ID_A));
  assert.notEqual(ref, createHmac("sha256", SYNTHETIC_KEY).update(ID_A).digest("hex"));
  assert.notEqual(ref, hex(hasher.hash(TARGET, { kind: "delete" })));

  for (const key of [new Uint8Array(31), "a".repeat(64), null, undefined, [1, 2, 3]]) {
    throwsEcho(() => createDocRefHasher(key as Uint8Array), "key-invalid");
  }
  const key = new Uint8Array(32).fill(0x11);
  const keyed = createDocRefHasher(key);
  const before = keyed.ref(ACCOUNTS_NS, ID_A);
  key.fill(0);
  assert.equal(keyed.ref(ACCOUNTS_NS, ID_A), before);
});

test("hash: refuses a target, an op or an image it cannot hash exactly, value-free", () => {
  const planted = new Map<string, unknown>([["_id", ID], ["displayName", PLANTED], ["email", PLANTED]]);
  const op = opOf(planted);
  for (const target of [
    { ...TARGET, ns: PLANTED },
    { ...TARGET, ns: "nodot" },
    { ...TARGET, docId: PLANTED },
    { ...TARGET, docId: "" },
    { ...TARGET, group: "Profile" },
    { ...TARGET, paths: [] },
    { ...TARGET, paths: ["email", "email"] },
    { ...TARGET, paths: ["_id"] },
    { ...TARGET, paths: ["a.b"] },
    { ...TARGET, paths: ["$set"] },
    { ...TARGET, paths: [""] },
    { ...TARGET, paths: ["__proto__"] },
    { ...TARGET, paths: [PLANTED.replace(".", "\u0000")] },
  ]) {
    throwsEcho(() => hasher.hash(target, fromOp(op)), "target-invalid");
  }
  throwsEcho(() => hasher.hash(TARGET, fromOp({ ...op, ns: "gogocash.other" })), "op-mismatch");
  // An update that writes another group's paths does not hash this one.
  throwsEcho(() => hasher.hash({ ...TARGET, group: "core", paths: ACCOUNTS_PATHS.core! }, fromOp(op)), "op-path-missing");
  throwsEcho(
    () =>
      hasher.hash(
        TARGET,
        fromOp({
          kind: "update",
          ns: ACCOUNTS_NS,
          key: ID,
          update: { $set: { displayName: PLANTED, email: PLANTED }, $unset: { email: "", prefs: "", tags: "" } },
        }),
      ),
    "op-path-conflict",
  );
  const bytes = BSON.serialize(planted);
  throwsEcho(() => hasher.hash(TARGET, { kind: "post-image", bytes: bytes.subarray(0, bytes.length - 3) }), "image-malformed");
  throwsEcho(() => hasher.hash(TARGET, { kind: "post-image", bytes: new Uint8Array(0) }), "image-malformed");
  // A declared length shorter than the bytes: one document and then more.
  throwsEcho(() => hasher.hash(TARGET, { kind: "post-image", bytes: Uint8Array.of(...bytes, 0x00) }), "image-malformed");
  const twice = rawDocument([element("_id", ID), element("email", PLANTED), element("email", "other@example.invalid")]);
  throwsEcho(() => hasher.hash(TARGET, { kind: "post-image", bytes: twice }), "image-ambiguous");
  // A duplicate outside the group's paths does not stop the group's hash.
  const elsewhere = rawDocument([element("_id", ID), element("tier", "a"), element("tier", "b"), element("displayName", "Synthetic A")]);
  assert.equal(hashOf({ kind: "post-image", bytes: elsewhere }), hashOf(image({ _id: ID, displayName: "Synthetic A" })));
});
