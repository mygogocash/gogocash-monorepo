// The reverse consumer on PGlite (one fresh in-memory database per test),
// plus the parts that need no database: the namespace checks, the
// projection's roundtrip invariant and value types, toMongoCodec over the
// real siwenonces contract, and the Mongo writer over a fake client
// (#3016 V2). The two-connection cases skip here; the pg tier runs them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import {
  BSON,
  Decimal128,
  Double,
  Int32,
  Long,
  MongoServerError,
  ObjectId,
  type Document,
  type MongoClient,
} from "mongodb";

import { modelFor, newObjectId, toMongo, toPg, TransformError, type PgRows } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { objectIdKey, toMongoCodec } from "../src/reverse/codec.ts";
import { createReverseConsumer, ReverseError, ReverseSpecError, type ReverseNamespace } from "../src/reverse/consumer.ts";
import { createMongoReverseTarget } from "../src/reverse/mongo-writer.ts";
import { projectOp, type MongoOp } from "../src/reverse/project.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import {
  ACCOUNTS_PATHS,
  accountsNamespace,
  memoryTarget,
  RAW_READ,
  reverseConsumerSuite,
} from "./support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";

reverseConsumerSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { reverse: "reverse_rw" },
    close: () => db.close(),
  };
}, "pglite");

// ------------------------------------------------------ namespace checks

/** A SqlClient that must never be reached: construction is checked before any query. */
const unreachable: SqlClient = {
  query: () => Promise.reject(new Error("unreachable")),
  transaction: () => Promise.reject(new Error("unreachable")),
};

const withPaths = (paths: Readonly<Record<string, readonly string[]>>): ReverseNamespace => ({
  ...accountsNamespace(),
  paths,
});

function refuses(namespaces: readonly ReverseNamespace[], code: string, options: { batchSize?: number } = {}): void {
  assert.throws(
    () => createReverseConsumer({ sql: unreachable, target: memoryTarget(), namespaces, ...options }),
    (error: unknown) => error instanceof ReverseSpecError && error.code === code,
    code,
  );
}

test("the consumer accepts the synthetic namespace", () => {
  createReverseConsumer({ sql: unreachable, target: memoryTarget(), namespaces: [accountsNamespace()] });
});

test("the consumer refuses a path in two groups, _id, a dotted or $-prefixed path, and a group without paths", () => {
  refuses([withPaths({ ...ACCOUNTS_PATHS, links: ["links", "tier"] })], "path-in-two-groups");
  for (const path of ["_id", "a.b", "$x", "", "__proto__", "nul\u0000name"]) {
    refuses([withPaths({ ...ACCOUNTS_PATHS, links: [path] })], "path-invalid");
  }
  const { links: _links, ...withoutLinks } = ACCOUNTS_PATHS;
  refuses([withPaths(withoutLinks)], "paths-missing");
  refuses([withPaths({ ...ACCOUNTS_PATHS, links: [] })], "paths-missing");
  refuses([withPaths({ ...ACCOUNTS_PATHS, wallets: ["wallets"] })], "group-unknown");
});

test("the consumer refuses a duplicate or malformed namespace and a bad batch size", () => {
  refuses([accountsNamespace(), accountsNamespace()], "ns-duplicate");
  refuses([accountsNamespace({ ...ACCOUNTS_SPEC, ns: "accounts" })], "ns-shape");
  for (const batchSize of [0, -1, 1.5, 100_001]) refuses([accountsNamespace()], "batch-size", { batchSize });
});

// ------------------------------------------------------------ projection

const ID = "65e0000000000000000000f6";
const NS = "gogocash.things";

/** The element bytes (type, name, value) of `{ name: value }`, for hand-built documents. */
function element(name: string, value: unknown): Uint8Array {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
}

/** A document from raw elements: the length prefix, the elements, the terminator. */
function rawDocument(...elements: Uint8Array[]): Uint8Array {
  const size = 4 + elements.reduce((sum, el) => sum + el.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const el of elements) {
    out.set(el, at);
    at += el.length;
  }
  return out;
}

const project = (bytes: Uint8Array | null, paths: readonly string[] | "all", key: unknown = ObjectId.createFromHexString(ID)) =>
  projectOp({ ns: NS, key, bytes, paths });

function notProjectable(bytes: Uint8Array, why: string): void {
  assert.throws(
    () => project(bytes, ["a"]),
    (error: unknown) =>
      error instanceof ReverseError && error.code === "document-not-projectable" && error.ns === NS && error.detail === null,
    why,
  );
}

test("projection refuses documents a JS object cannot carry byte for byte", () => {
  const id = element("_id", ObjectId.createFromHexString(ID));
  notProjectable(rawDocument(id, element("a", 1), element("a", 2)), "duplicate top-level names");
  notProjectable(
    new Uint8Array(BSON.serialize(new Map<string, unknown>([["_id", ObjectId.createFromHexString(ID)], ["b", 1], ["2", 2]]))),
    "an integer-like key that a JS object moves first",
  );
  // 0x10 (int32), the name 0xff (not UTF-8), its terminator, then the int32.
  notProjectable(rawDocument(id, Uint8Array.of(0x10, 0xff, 0x00, 1, 0, 0, 0)), "an invalid UTF-8 name");
  // 0x03 (document), the name "a", its terminator, then a document holding x twice.
  const nested = rawDocument(element("x", 1), element("x", 2));
  notProjectable(rawDocument(id, Uint8Array.of(0x03, 0x61, 0x00, ...nested)), "a nested duplicate name");
  const date = element("a", new Date(0));
  new DataView(date.buffer, date.byteOffset).setBigInt64(3, 9_000_000_000_000_000n, true);
  notProjectable(rawDocument(id, date), "a date outside the JS range");
});

test("projection keeps each value's BSON type in $set: Int32, Double, -0, Long, Decimal128, Date, ObjectId", () => {
  const source = {
    _id: ObjectId.createFromHexString(ID),
    i: new Int32(5),
    d: new Double(2),
    z: new Double(-0),
    l: Long.fromString("9007199254740993"),
    m: Decimal128.fromString("1.10"),
    t: new Date(1_759_000_000_123),
    o: ObjectId.createFromHexString("65e0000000000000000000a7"),
  };
  const paths = ["i", "d", "z", "l", "m", "t", "o"];
  const op = project(new Uint8Array(BSON.serialize(source)), paths);
  assert.ok(op.kind === "update");
  const set = op.update.$set!;
  assert.ok(set.i instanceof Int32 && set.i.value === 5);
  assert.ok(set.d instanceof Double && set.d.value === 2);
  assert.ok(set.z instanceof Double && Object.is(set.z.value, -0));
  assert.ok(set.l instanceof Long && set.l.toString() === "9007199254740993");
  assert.ok(set.m instanceof Decimal128 && set.m.toString() === "1.10");
  assert.ok(set.t instanceof Date && set.t.getTime() === 1_759_000_000_123);
  assert.ok(set.o instanceof ObjectId && set.o.toHexString() === "65e0000000000000000000a7");
  assert.equal(op.update.$unset, undefined);
  // Each value serializes to the source's bytes.
  for (const path of paths) {
    assert.ok(
      Buffer.from(BSON.serialize({ v: set[path] })).equals(Buffer.from(BSON.serialize({ v: source[path as keyof typeof source] }))),
      path,
    );
  }
});

test("projection: absent paths are $unset, explicit nulls are $set, _id is never set; delete and replace", () => {
  const bytes = new Uint8Array(BSON.serialize({ _id: ObjectId.createFromHexString(ID), a: null, b: "x", extra: 1 }));
  const op = project(bytes, ["a", "b", "c"]);
  assert.ok(op.kind === "update");
  assert.deepEqual(op.update, { $set: { a: null, b: "x" }, $unset: { c: "" } });
  assert.deepEqual(project(bytes, ["c"]), { kind: "update", ns: NS, key: ObjectId.createFromHexString(ID), update: { $unset: { c: "" } } });

  assert.deepEqual(project(null, ["a"]), { kind: "delete", ns: NS, key: ObjectId.createFromHexString(ID) });

  const replace = project(bytes, "all");
  assert.ok(replace.kind === "replace");
  assert.ok(Buffer.from(BSON.serialize(replace.document)).equals(Buffer.from(bytes)));
});

test("projection refuses a document whose _id is not the one the doc_id names", () => {
  const bytes = new Uint8Array(BSON.serialize({ _id: ObjectId.createFromHexString(ID), a: 1 }));
  for (const key of [ID, ObjectId.createFromHexString("65e0000000000000000000a7")]) {
    assert.throws(
      () => project(bytes, ["a"], key),
      (error: unknown) => error instanceof ReverseError && error.code === "key-ambiguous" && error.ns === NS,
    );
  }
  assert.throws(
    () => project(new Uint8Array(BSON.serialize({ a: 1 })), ["a"]),
    (error: unknown) => error instanceof ReverseError && error.code === "key-ambiguous",
  );
});

test("objectIdKey takes 24 lower-case hex digits only", () => {
  assert.equal(objectIdKey(ID).toHexString(), ID);
  for (const text of ["65E0000000000000000000F6", ID.slice(1), `${ID}0`, "abcdefghijkl", ""]) {
    assert.throws(
      () => objectIdKey(text),
      (error: unknown) => error instanceof ReverseError && error.code === "key-invalid" && error.detail === null,
      text,
    );
  }
});

// --------------------------------------------- toMongoCodec (siwenonces)

function siweModel() {
  const contract = validateContract(
    JSON.parse(readFileSync(new URL("../../../packages/db/contracts/code/siwenonces.json", import.meta.url), "utf8")),
  );
  assert.ok(contract.ok, "siwenonces.json must validate");
  return modelFor(contract.contract);
}

test("toMongoCodec over the real siwenonces contract: a listed null is $set null, an absent field is $unset", async () => {
  const model = siweModel();
  const base = {
    _id: ObjectId.createFromHexString(ID),
    __v: 0,
    address: "0xsynthetic",
    createdAt: new Date(1_759_000_000_123),
  };
  const rowsByDoc = new Map<string, PgRows | null>([
    ["listed", toPg(model, new Uint8Array(BSON.serialize({ ...base, nonce: null, updatedAt: new Date(1_759_000_000_124) })))],
    ["absent", toPg(model, new Uint8Array(BSON.serialize({ ...base, updatedAt: new Date(1_759_000_000_124) })))],
    ["gone", null],
  ]);
  assert.deepEqual(rowsByDoc.get("listed")!.parent.cells._null_present, ["nonce"]);
  assert.deepEqual(rowsByDoc.get("absent")!.parent.cells._null_present, []);
  const reads: string[] = [];
  const codec = toMongoCodec(
    model,
    async (_tx, docId) => {
      reads.push(docId);
      return rowsByDoc.get(docId) ?? null;
    },
    () => ObjectId.createFromHexString(ID),
  );
  const op = async (docId: string): Promise<MongoOp> =>
    projectOp({ ns: "gogocash.siwenonces", key: codec.key(docId), bytes: await codec.read(unreachable, docId), paths: ["nonce", "address"] });

  const listed = await op("listed");
  assert.ok(listed.kind === "update");
  assert.deepEqual(listed.update, { $set: { nonce: null, address: "0xsynthetic" } });
  const absent = await op("absent");
  assert.ok(absent.kind === "update");
  assert.deepEqual(absent.update, { $set: { address: "0xsynthetic" }, $unset: { nonce: "" } });
  assert.equal((await op("gone")).kind, "delete");
  assert.deepEqual(reads, ["listed", "absent", "gone"]);
});

test("toMongoCodec truncates leftover-µs timestamptz cells toward -infinity before toMongo", async () => {
  const model = siweModel();
  const leftoverOf = (createdAt: Date, leftoverMicros: bigint): PgRows => {
    const rows = toPg(
      model,
      new Uint8Array(BSON.serialize({ _id: ObjectId.createFromHexString(ID), __v: 0, address: "0xsynthetic", createdAt })),
    );
    return { ...rows, parent: { table: rows.parent.table, cells: { ...rows.parent.cells, createdAt: leftoverMicros } } };
  };
  const codecOf = (rows: PgRows) =>
    toMongoCodec(
      model,
      async () => rows,
      () => ObjectId.createFromHexString(ID),
    );
  const parsed = async (rows: PgRows): Promise<{ createdAt: Date }> => {
    assert.throws(
      () => toMongo(model, rows),
      (error: unknown) => error instanceof TransformError && error.code === "sub-millisecond" && error.path === "createdAt",
    );
    const bytes = await codecOf(rows).read(unreachable, ID);
    assert.ok(bytes !== null);
    return BSON.deserialize(bytes, RAW_READ) as { createdAt: Date };
  };

  const whole = await parsed(leftoverOf(new Date(1_700_000_000_000), 1_700_000_000_000_500n));
  assert.ok(whole.createdAt instanceof Date);
  assert.equal(whole.createdAt.getTime(), 1_700_000_000_000);

  const negative = await parsed(leftoverOf(new Date(-1), -1n));
  assert.ok(negative.createdAt instanceof Date);
  assert.equal(negative.createdAt.getTime(), -1);
});

test("toMongoCodec reverses a PG-native newObjectId as a BSON ObjectId with that timestamp prefix", async () => {
  const model = siweModel();
  const nowMs = 1_700_000_123_456;
  const minted = newObjectId(nowMs);
  const hex = minted.toHexString();
  const rows = toPg(
    model,
    new Uint8Array(
      BSON.serialize({
        _id: ObjectId.createFromHexString(hex),
        __v: 0,
        address: "0xsynthetic",
        createdAt: new Date(nowMs),
      }),
    ),
  );
  const codec = toMongoCodec(
    model,
    async () => rows,
    objectIdKey,
  );
  assert.equal((codec.key(hex) as ObjectId).toHexString(), hex);
  const bytes = await codec.read(unreachable, hex);
  assert.ok(bytes !== null);
  const parsed = BSON.deserialize(bytes, RAW_READ) as { _id: ObjectId };
  assert.ok(parsed._id instanceof ObjectId);
  assert.equal(parsed._id.toHexString(), hex);
  assert.equal(parsed._id.getTimestamp().getTime(), Math.floor(nowMs / 1000) * 1000);
});

// -------------------------------------------------- writer (fake client)

interface Call {
  readonly method: string;
  readonly db: string;
  readonly collection: string;
  readonly args: readonly unknown[];
}

function fakeClient(reply: (method: string) => unknown): { client: MongoClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    db: (db: string) => ({
      collection: (collection: string) =>
        Object.fromEntries(
          ["updateOne", "replaceOne", "deleteOne"].map((method) => [
            method,
            async (...args: unknown[]) => {
              calls.push({ method, db, collection, args });
              const result = reply(method);
              if (result instanceof Error) throw result;
              return result;
            },
          ]),
        ),
    }),
  } as unknown as MongoClient;
  return { client, calls };
}

test("the writer sends upserts and deletes with w:'majority', j:true and timeoutMS, split on the first dot", async () => {
  const { client, calls } = fakeClient((method) =>
    method === "deleteOne"
      ? { acknowledged: true, deletedCount: 0 }
      : { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: null },
  );
  const target = createMongoReverseTarget(client, { timeoutMS: 5_000 });
  const key = ObjectId.createFromHexString(ID);
  const ns = "gogocash.things.v2";

  assert.deepEqual(await target.write({ kind: "update", ns, key, update: { $set: { a: 1 } } }), {
    kind: "update",
    matched: 0,
    upserted: true,
  });
  assert.deepEqual(await target.write({ kind: "replace", ns, key, document: { _id: key, a: 1 } }), {
    kind: "replace",
    matched: 0,
    upserted: true,
  });
  assert.deepEqual(await target.write({ kind: "delete", ns, key }), { kind: "delete", deleted: 0 });

  const concern = { writeConcern: { w: "majority", j: true }, timeoutMS: 5_000 };
  assert.deepEqual(
    calls.map((call) => [call.method, call.db, call.collection]),
    [
      ["updateOne", "gogocash", "things.v2"],
      ["replaceOne", "gogocash", "things.v2"],
      ["deleteOne", "gogocash", "things.v2"],
    ],
  );
  assert.deepEqual(calls[0]!.args, [{ _id: key }, { $set: { a: 1 } }, { ...concern, upsert: true }]);
  assert.deepEqual(calls[1]!.args, [{ _id: key }, { _id: key, a: 1 }, { ...concern, upsert: true }]);
  assert.deepEqual(calls[2]!.args, [{ _id: key }, concern]);
});

test("the writer turns a server error or an unacknowledged write into a value-free ReverseError", async () => {
  const planted = "synthetic-value@example.invalid";
  const duplicate = new MongoServerError({
    message: `E11000 duplicate key error collection: gogocash.things index: email_1 dup key: { email: "${planted}" }`,
    code: 11000,
    keyValue: { email: planted },
  });
  let reply: unknown = duplicate;
  const { client } = fakeClient(() => reply);
  const target = createMongoReverseTarget(client, { timeoutMS: 5_000 });
  const op: MongoOp = { kind: "update", ns: NS, key: ObjectId.createFromHexString(ID), update: { $set: { email: null } } };

  await assert.rejects(target.write(op), (error: unknown) => {
    assert.ok(error instanceof ReverseError);
    assert.equal(error.code, "mongo-write-failed");
    assert.equal(error.detail, 11000);
    assert.equal(error.message, `mongo-write-failed ${NS} 11000`);
    assert.doesNotMatch(JSON.stringify({ ...error, message: error.message }), new RegExp(planted));
    assert.equal(error.cause, undefined);
    return true;
  });

  reply = { acknowledged: false };
  await assert.rejects(
    target.write(op),
    (error: unknown) => error instanceof ReverseError && error.code === "mongo-write-failed" && error.detail === "unacknowledged",
  );

  reply = Object.assign(new Error(`connection to ${planted} closed`), { name: "MongoNetworkError" });
  await assert.rejects(target.write(op), (error: unknown) => {
    assert.ok(error instanceof ReverseError && error.code === "mongo-write-failed");
    assert.equal(error.detail, "MongoNetworkError");
    assert.doesNotMatch(error.message, new RegExp(planted));
    return true;
  });
});

test("the writer refuses a timeoutMS that is not a positive integer", () => {
  const { client } = fakeClient(() => null);
  for (const timeoutMS of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => createMongoReverseTarget(client, { timeoutMS }), RangeError);
  }
});

// Keeps RAW_READ honest: it is the read the consumer's roundtrip check uses.
test("RAW_READ keeps every numeric wrapper", () => {
  const doc: Document = BSON.deserialize(BSON.serialize({ i: new Int32(1), d: new Double(1), l: Long.fromNumber(1) }), RAW_READ);
  assert.ok(doc.i instanceof Int32 && doc.d instanceof Double && doc.l instanceof Long);
});
