import assert from "node:assert/strict";
import { test } from "node:test";

import { keyHex } from "../src/compare/key.ts";
import {
  WindowError,
  windowIndexer,
  type WindowIndex,
  type WindowTouch,
} from "../src/compare/window.ts";
import {
  applyOpsEntry,
  batchedWriteEntry,
  bool,
  commandOp,
  deleteOp,
  deltaOp,
  doc,
  embed,
  entry,
  insertOp,
  int32,
  keyOf,
  noopOp,
  objectId,
  partialTxnBatchedEntry,
  partialTxnEntry,
  preparedTxnEntry,
  replaceOp,
  str,
  type OpSpec,
  type TxnLink,
} from "./support/archives.ts";

const NS = "app.users";
const oid = (n: number) =>
  Uint8Array.from([0x65, 0x30, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const user = (n: number, version = 0) =>
  doc(objectId("_id", oid(n)), str("name", `user-${n}`), int32("v", version));

function index(entries: readonly Uint8Array[], maxRetainedBytes?: number) {
  const indexer = windowIndexer(
    maxRetainedBytes === undefined ? {} : { maxRetainedBytes },
  );
  for (const e of entries) indexer.add(e);
  return indexer.finish();
}

function touchOf(idx: WindowIndex, ns: string, raw: Uint8Array): WindowTouch {
  const touch = idx.touched.get(ns)?.get(keyHex(keyOf(raw)));
  assert.ok(touch !== undefined, "the key was expected in the window");
  return touch;
}

const sameBytes = (a: Uint8Array | null, b: Uint8Array) =>
  a !== null && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

test("an in-window insert is present with the inserted document", () => {
  const idx = index([entry(100, 1, insertOp(NS, user(1)))]);
  const touch = touchOf(idx, NS, user(1));
  assert.equal(touch.state, "present");
  assert.ok(sameBytes(touch.doc, user(1)));
  assert.ok(sameBytes(touch.key, keyOf(user(1))));
  assert.equal(idx.entries, 1);
  assert.deepEqual(idx.lastTs, { t: 100, i: 1 });
});

test("a delete is absent", () => {
  const idx = index([entry(100, 1, deleteOp(NS, keyOf(user(2))))]);
  const touch = touchOf(idx, NS, user(2));
  assert.equal(touch.state, "absent");
  assert.equal(touch.doc, null);
});

test("a replacement update is present with its o", () => {
  const idx = index([entry(100, 1, replaceOp(NS, user(3, 7)))]);
  const touch = touchOf(idx, NS, user(3));
  assert.equal(touch.state, "present");
  assert.ok(sameBytes(touch.doc, user(3, 7)));
});

/** A $v:2 update of the document whose key is `key`, with these diff sections. */
const v2 = (ns: string, key: Uint8Array, ...sections: Uint8Array[]): OpSpec => ({
  op: "u",
  ns,
  o: doc(int32("$v", 2), embed("diff", doc(...sections))),
  o2: key,
});
/** The diff section setting the user fixture's version field. */
const setVersion = (version: number) => embed("u", doc(int32("v", version)));

const deltaCounts = (idx: WindowIndex) => ({
  deltas: idx.deltas,
  applied: idx.deltasApplied,
  withoutPreImage: idx.deltasWithoutPreImage,
  refused: idx.deltasRefused,
});

test("a $v:2 delta without a window-held pre-image is unresolved: its base is the fuzzy dump", () => {
  const idx = index([entry(100, 1, deltaOp(NS, keyOf(user(4))))]);
  assert.equal(touchOf(idx, NS, user(4)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(4)).doc, null);
  assert.deepEqual(deltaCounts(idx), { deltas: 1, applied: 0, withoutPreImage: 1, refused: 0 });
});

test("a $v:2 delta onto a document the window inserted is replayed exactly", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(70))),
    entry(100, 2, v2(NS, keyOf(user(70)), setVersion(7))),
  ]);
  const touch = touchOf(idx, NS, user(70));
  assert.equal(touch.state, "present");
  assert.ok(sameBytes(touch.doc, user(70, 7)));
  assert.deepEqual(deltaCounts(idx), { deltas: 1, applied: 1, withoutPreImage: 0, refused: 0 });
});

test("deltas replay in log order, through a replacement and an appended field", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(71))),
    entry(100, 2, v2(NS, keyOf(user(71)), setVersion(1))),
    entry(100, 3, replaceOp(NS, user(71, 5))),
    entry(100, 4, v2(NS, keyOf(user(71)), setVersion(6), embed("i", doc(str("tier", "gold"))))),
  ]);
  const touch = touchOf(idx, NS, user(71));
  assert.equal(touch.state, "present");
  assert.ok(
    sameBytes(
      touch.doc,
      doc(objectId("_id", oid(71)), str("name", "user-71"), int32("v", 6), str("tier", "gold")),
    ),
  );
  assert.deepEqual(deltaCounts(idx), { deltas: 2, applied: 2, withoutPreImage: 0, refused: 0 });
});

test("a delta after a delete, or onto an unresolved document, has no pre-image", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(72))),
    entry(100, 2, deleteOp(NS, keyOf(user(72)))),
    entry(100, 3, v2(NS, keyOf(user(72)), setVersion(1))),
    entry(100, 4, deltaOp(NS, keyOf(user(73)))),
    entry(100, 5, v2(NS, keyOf(user(73)), setVersion(2))),
  ]);
  assert.equal(touchOf(idx, NS, user(72)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(73)).state, "unresolved");
  assert.deepEqual(deltaCounts(idx), { deltas: 3, applied: 0, withoutPreImage: 3, refused: 0 });
});

test("a delta the applier refuses leaves its document unresolved, never guessed", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(74))),
    // A delete of a field the pre-image lacks: never logged against it.
    entry(100, 2, v2(NS, keyOf(user(74)), embed("d", doc(bool("gone", 0))))),
    entry(100, 3, insertOp(NS, user(75))),
    // A $set-shaped o is not a $v:2 delta.
    entry(100, 4, { op: "u", ns: NS, o: doc(embed("$set", doc(int32("v", 1)))), o2: keyOf(user(75)) }),
    entry(100, 5, insertOp(NS, user(76))),
    // A delta that changes _id: the post-image no longer has the entry's key.
    entry(100, 6, v2(NS, keyOf(user(76)), embed("u", doc(objectId("_id", oid(77)))))),
  ]);
  for (const n of [74, 75, 76]) {
    assert.equal(touchOf(idx, NS, user(n)).state, "unresolved", `user ${n}`);
    assert.equal(touchOf(idx, NS, user(n)).doc, null, `user ${n}`);
  }
  assert.deepEqual(deltaCounts(idx), { deltas: 3, applied: 0, withoutPreImage: 0, refused: 3 });
});

test("a delta in a committed transaction replays at the commit, against the state then", () => {
  const idx = index([
    // The base is a chunk of the same transaction.
    partialTxnEntry(100, 1, [insertOp(NS, user(80))], link(7, 1n, null)),
    applyOpsEntry(100, 2, [v2(NS, keyOf(user(80)), setVersion(2))], link(7, 1n, { t: 100, i: 1 })),
    // The base is outside; the delta is a staged chunk.
    entry(100, 3, insertOp(NS, user(81))),
    partialTxnEntry(100, 4, [v2(NS, keyOf(user(81)), setVersion(3))], link(8, 1n, null)),
    applyOpsEntry(100, 5, [], link(8, 1n, { t: 100, i: 4 })),
  ]);
  assert.ok(sameBytes(touchOf(idx, NS, user(80)).doc, user(80, 2)));
  assert.ok(sameBytes(touchOf(idx, NS, user(81)).doc, user(81, 3)));
  assert.deepEqual(deltaCounts(idx), { deltas: 2, applied: 2, withoutPreImage: 0, refused: 0 });
  assert.equal(idx.brokenTransactions, 0);
});

test("a delta in a transaction with no commit, or a prepared one, stays unresolved", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(82))),
    partialTxnEntry(100, 2, [v2(NS, keyOf(user(82)), setVersion(1))], link(9, 1n, null)),
    entry(100, 3, insertOp(NS, user(83))),
    preparedTxnEntry(100, 4, [v2(NS, keyOf(user(83)), setVersion(1))]),
  ]);
  assert.equal(touchOf(idx, NS, user(82)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(83)).state, "unresolved");
  assert.equal(idx.openTransactions, 1);
  assert.deepEqual(deltaCounts(idx), { deltas: 2, applied: 0, withoutPreImage: 0, refused: 0 });
});

test("a replayed document past maxRetainedBytes is unresolved and sets overflow", () => {
  const base = user(86);
  const idx = index(
    [
      entry(100, 1, insertOp(NS, base)),
      entry(100, 2, v2(NS, keyOf(base), embed("i", doc(str("tier", "gold"))))),
    ],
    base.length + keyOf(base).length,
  );
  assert.equal(touchOf(idx, NS, base).state, "unresolved");
  assert.equal(idx.overflow, true);
  assert.equal(idx.deltasApplied, 1);
});

test("a replacement is the document mongod stores: _id moved to the front, never absent", () => {
  const idLast = doc(str("name", "user-84"), int32("v", 1), objectId("_id", oid(84)));
  const idx = index([
    entry(100, 1, replaceOp(NS, idLast)),
    entry(100, 2, { op: "u", ns: NS, o: doc(str("name", "user-85")), o2: keyOf(user(85)) }),
  ]);
  assert.equal(touchOf(idx, NS, user(84)).state, "present");
  assert.ok(sameBytes(touchOf(idx, NS, user(84)).doc, user(84, 1)));
  assert.equal(touchOf(idx, NS, user(85)).state, "unresolved");
});

test("an update whose o has a $-operator field is unresolved", () => {
  const idx = index([
    entry(100, 1, {
      op: "u",
      ns: NS,
      o: doc(int32("$set", 1)),
      o2: keyOf(user(4)),
    }),
  ]);
  assert.equal(touchOf(idx, NS, user(4)).state, "unresolved");
});

test("applies the nested ops of an applyOps entry in array order", () => {
  const idx = index([
    applyOpsEntry(100, 1, [
      insertOp(NS, user(5)),
      insertOp("app.orders", user(6)),
      deleteOp(NS, keyOf(user(5))),
      insertOp(NS, user(7)),
    ]),
  ]);
  assert.equal(touchOf(idx, NS, user(5)).state, "absent");
  assert.equal(touchOf(idx, "app.orders", user(6)).state, "present");
  assert.equal(touchOf(idx, NS, user(7)).state, "present");
  assert.deepEqual(idx.lastTs, { t: 100, i: 1 });
  assert.equal(idx.entries, 1);
});

test("a partialTxn entry without the transaction fields is unresolved and a broken transaction", () => {
  const idx = index([
    partialTxnEntry(100, 1, [
      insertOp(NS, user(8)),
      deleteOp(NS, keyOf(user(9))),
    ]),
  ]);
  assert.equal(touchOf(idx, NS, user(8)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(9)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(8)).doc, null);
  assert.equal(idx.brokenTransactions, 1);
  assert.equal(idx.openTransactions, 0);
});

const link = (
  session: number,
  txnNumber: bigint,
  prev: { t: number; i: number } | null,
): TxnLink => ({ session, txnNumber, prev });

test("a committed multi-entry transaction applies its partialTxn chunks at the commit, exactly", () => {
  // The 8.0.28 layout: partialTxn chunks, then the committing applyOps.
  const idx = index([
    partialTxnEntry(
      100,
      1,
      [insertOp(NS, user(8)), deleteOp(NS, keyOf(user(9)))],
      link(1, 2n, null),
    ),
    partialTxnEntry(
      100,
      2,
      [replaceOp(NS, user(10, 3))],
      link(1, 2n, { t: 100, i: 1 }),
    ),
    applyOpsEntry(100, 3, [insertOp(NS, user(11))], link(1, 2n, { t: 100, i: 2 })),
  ]);
  assert.equal(touchOf(idx, NS, user(8)).state, "present");
  assert.ok(sameBytes(touchOf(idx, NS, user(8)).doc, user(8)));
  assert.equal(touchOf(idx, NS, user(9)).state, "absent");
  assert.equal(touchOf(idx, NS, user(10)).state, "present");
  assert.ok(sameBytes(touchOf(idx, NS, user(10)).doc, user(10, 3)));
  assert.equal(touchOf(idx, NS, user(11)).state, "present");
  assert.equal(idx.brokenTransactions, 0);
  assert.equal(idx.openTransactions, 0);
  assert.deepEqual(idx.lastTs, { t: 100, i: 3 });
});

test("transactions of different sessions chain independently, and later writes still win", () => {
  const idx = index([
    partialTxnEntry(100, 1, [insertOp(NS, user(12))], link(1, 7n, null)),
    applyOpsEntry(100, 2, [insertOp(NS, user(13))], link(1, 7n, { t: 100, i: 1 })),
    partialTxnEntry(100, 3, [replaceOp(NS, user(12, 4))], link(2, 7n, null)),
    applyOpsEntry(100, 4, [deleteOp(NS, keyOf(user(13)))], link(2, 7n, { t: 100, i: 3 })),
    entry(100, 5, deleteOp(NS, keyOf(user(12)))),
  ]);
  assert.equal(touchOf(idx, NS, user(12)).state, "absent");
  assert.equal(touchOf(idx, NS, user(13)).state, "absent");
  assert.equal(idx.brokenTransactions, 0);
});

test("a one-entry transaction or batched write (prevOpTime zero) applies at once", () => {
  const idx = index([
    applyOpsEntry(100, 1, [insertOp(NS, user(14)), insertOp(NS, user(15))], link(3, 1n, null)),
  ]);
  assert.equal(touchOf(idx, NS, user(14)).state, "present");
  assert.equal(touchOf(idx, NS, user(15)).state, "present");
  assert.equal(idx.brokenTransactions, 0);
});

test("a retryable insertMany logged as chained multiOpType:1 entries is exact, not a broken transaction", () => {
  // The 8.0.28 layout of a retryable insertMany too large for one entry: one
  // txnNumber, the first entry at prevOpTime zero, each later one chained to
  // the entry before it, and no partialTxn anywhere.
  const idx = index([
    batchedWriteEntry(100, 1, [insertOp(NS, user(30)), insertOp(NS, user(31))], link(4, 2n, null)),
    batchedWriteEntry(100, 2, [insertOp(NS, user(32))], link(4, 2n, { t: 100, i: 1 })),
    batchedWriteEntry(100, 3, [insertOp(NS, user(33))], link(4, 2n, { t: 100, i: 2 })),
  ]);
  for (const n of [30, 31, 32, 33]) {
    assert.equal(touchOf(idx, NS, user(n)).state, "present", `user ${n}`);
    assert.ok(sameBytes(touchOf(idx, NS, user(n)).doc, user(n)), `user ${n}`);
  }
  assert.equal(idx.brokenTransactions, 0);
  assert.equal(idx.openTransactions, 0);
});

test("a retryable batched write whose earlier entries are before the window is still exact", () => {
  // Each multiOpType:1 entry is applied on its own, so the window may begin
  // in the middle of the batch.
  const idx = index([
    batchedWriteEntry(100, 1, [insertOp(NS, user(34))], link(4, 3n, { t: 99, i: 9 })),
    entry(100, 2, deleteOp(NS, keyOf(user(34)))),
    batchedWriteEntry(100, 3, [insertOp(NS, user(35))], link(4, 3n, { t: 100, i: 1 })),
  ]);
  assert.equal(touchOf(idx, NS, user(34)).state, "absent");
  assert.equal(touchOf(idx, NS, user(35)).state, "present");
  assert.equal(idx.brokenTransactions, 0);
});

test("only multiOpType 1 marks a batched write: the same chain with multiOpType 0 is a broken transaction", () => {
  // 0 is the legacy multi-op type, which 8.0.28 does not write for a
  // retryable batch. Any value but 1 keeps the entry on the transaction
  // path, so a chain of them fails closed instead of applying as a batch.
  const idx = index([
    batchedWriteEntry(100, 1, [insertOp(NS, user(39))], link(4, 5n, null), 0),
    batchedWriteEntry(100, 2, [insertOp(NS, user(40))], link(4, 5n, { t: 100, i: 1 }), 0),
  ]);
  assert.ok(idx.brokenTransactions > 0);
});

test("a multiOpType:1 entry that also carries partialTxn is still staged as a transaction", () => {
  // Never written by 8.0.28; the transaction markers win, so such an entry
  // can only make the window stricter.
  const idx = index([
    partialTxnBatchedEntry(100, 1, [insertOp(NS, user(36))], link(4, 4n, null)),
  ]);
  assert.equal(touchOf(idx, NS, user(36)).state, "unresolved");
  assert.equal(idx.openTransactions, 1);
});

test("a commit entry's own write to a key wins over the transaction's earlier chunk", () => {
  // The chunks are applied first, then the committing entry's ops, in log
  // order: a replacement or a delete in the commit entry is the T0 state.
  const replaced = index([
    partialTxnEntry(100, 1, [insertOp(NS, user(37))], link(5, 1n, null)),
    applyOpsEntry(100, 2, [replaceOp(NS, user(37, 8))], link(5, 1n, { t: 100, i: 1 })),
  ]);
  assert.equal(touchOf(replaced, NS, user(37)).state, "present");
  assert.ok(sameBytes(touchOf(replaced, NS, user(37)).doc, user(37, 8)));

  const deleted = index([
    partialTxnEntry(100, 1, [insertOp(NS, user(38))], link(5, 2n, null)),
    applyOpsEntry(100, 2, [deleteOp(NS, keyOf(user(38)))], link(5, 2n, { t: 100, i: 1 })),
  ]);
  assert.equal(touchOf(deleted, NS, user(38)).state, "absent");
  assert.equal(deleted.brokenTransactions, 0);
});

test("a commit whose earlier chunks are not in the window is a broken transaction, its keys unresolved", () => {
  const before = index([
    applyOpsEntry(100, 1, [insertOp(NS, user(16))], link(1, 5n, { t: 99, i: 9 })),
  ]);
  assert.equal(touchOf(before, NS, user(16)).state, "unresolved");
  assert.equal(before.brokenTransactions, 1);

  // A gap: the commit points at an entry the window never saw.
  const gap = index([
    partialTxnEntry(100, 1, [insertOp(NS, user(17))], link(1, 6n, null)),
    applyOpsEntry(100, 3, [insertOp(NS, user(18))], link(1, 6n, { t: 100, i: 2 })),
  ]);
  assert.equal(touchOf(gap, NS, user(17)).state, "unresolved");
  assert.equal(touchOf(gap, NS, user(18)).state, "unresolved");
  assert.equal(gap.brokenTransactions, 1);
  assert.equal(gap.openTransactions, 0);
});

test("partialTxn chunks with no commit in the window stay unresolved and count as open", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(19))),
    partialTxnEntry(100, 2, [deleteOp(NS, keyOf(user(19)))], link(1, 8n, null)),
  ]);
  assert.equal(touchOf(idx, NS, user(19)).state, "unresolved");
  assert.equal(idx.openTransactions, 1);
  assert.equal(idx.brokenTransactions, 0);
});

test("a prepared transaction leaves every key unresolved, its earlier chunks included", () => {
  const idx = index([
    partialTxnEntry(100, 1, [insertOp(NS, user(20))], link(1, 9n, null)),
    preparedTxnEntry(100, 2, [insertOp(NS, user(21))], link(1, 9n, { t: 100, i: 1 })),
    preparedTxnEntry(100, 3, [deleteOp(NS, keyOf(user(22)))]),
  ]);
  for (const n of [20, 21, 22]) {
    assert.equal(touchOf(idx, NS, user(n)).state, "unresolved", `user ${n}`);
  }
  assert.equal(idx.openTransactions, 0);
});

test("staged transaction documents count toward maxRetainedBytes", () => {
  const idx = index(
    [
      partialTxnEntry(100, 1, [insertOp(NS, user(23)), insertOp(NS, user(24))], link(1, 10n, null)),
      applyOpsEntry(100, 2, [], link(1, 10n, { t: 100, i: 1 })),
    ],
    user(23).length + 40,
  );
  assert.equal(idx.overflow, true);
  assert.equal(touchOf(idx, NS, user(23)).state, "present");
  assert.equal(touchOf(idx, NS, user(24)).state, "unresolved");
  // The dropped document is not retained; every key is.
  assert.equal(
    idx.retainedBytes,
    user(23).length + 2 * keyOf(user(23)).length,
  );
});

test("a drop, rename, convertToCapped, emptycapped or dropDatabase leaves its namespace unresolved", () => {
  const idx = index([
    entry(100, 1, commandOp("app", doc(str("drop", "users")))),
    entry(
      100,
      2,
      commandOp(
        "app",
        doc(str("renameCollection", "app.a"), str("to", "app.b")),
      ),
    ),
    entry(
      100,
      3,
      commandOp("app", doc(str("convertToCapped", "logs"), int32("size", 9))),
    ),
    entry(100, 4, commandOp("app", doc(str("emptycapped", "caps")))),
    entry(100, 5, commandOp("shop", doc(int32("dropDatabase", 1)))),
  ]);
  for (const ns of [
    "app.users",
    "app.a",
    "app.b",
    "app.logs",
    "app.caps",
    "shop.orders",
  ]) {
    assert.equal(idx.namespaceUnresolved(ns), true, ns);
  }
  assert.equal(idx.namespaceUnresolved("app.orders"), false);
  assert.deepEqual([...idx.unresolvedNamespaces].sort(), [
    "app.a",
    "app.b",
    "app.caps",
    "app.logs",
    "app.users",
  ]);
  assert.deepEqual([...idx.unresolvedDatabases], ["shop"]);
});

test("ignores the system databases, noops and other commands", () => {
  const idx = index([
    entry(100, 1, insertOp("admin.system.version", user(1))),
    entry(100, 2, insertOp("config.settings", user(2))),
    entry(100, 3, insertOp("local.startup_log", user(3))),
    entry(100, 4, commandOp("admin", doc(str("drop", "system.version")))),
    entry(100, 5, commandOp("config", doc(int32("dropDatabase", 1)))),
    entry(100, 6, noopOp()),
    entry(100, 7, commandOp("app", doc(str("create", "fresh")))),
    entry(100, 8, commandOp("app", doc(str("createIndexes", "users")))),
  ]);
  assert.equal(idx.touched.size, 0);
  assert.equal(idx.unresolvedNamespaces.size, 0);
  assert.equal(idx.unresolvedDatabases.size, 0);
  assert.equal(idx.entries, 8);
  assert.deepEqual(idx.lastTs, { t: 100, i: 8 });
});

test("the last op by ts wins", () => {
  const idx = index([
    entry(100, 1, insertOp(NS, user(1))),
    entry(100, 2, deleteOp(NS, keyOf(user(1)))),
    entry(100, 3, deleteOp(NS, keyOf(user(2)))),
    entry(101, 1, insertOp(NS, user(2, 5))),
    entry(101, 2, deltaOp(NS, keyOf(user(3)))),
    entry(101, 3, replaceOp(NS, user(3, 6))),
  ]);
  assert.equal(touchOf(idx, NS, user(1)).state, "absent");
  assert.equal(touchOf(idx, NS, user(2)).state, "present");
  assert.ok(sameBytes(touchOf(idx, NS, user(2)).doc, user(2, 5)));
  assert.equal(touchOf(idx, NS, user(3)).state, "present");
  assert.deepEqual(idx.lastTs, { t: 101, i: 3 });
});

test("a ts regression throws a value-free WindowError", () => {
  const indexer = windowIndexer();
  indexer.add(entry(100, 2, insertOp(NS, user(1))));
  assert.throws(
    () => indexer.add(entry(100, 1, insertOp(NS, user(2)))),
    (error: unknown) =>
      error instanceof WindowError &&
      error.code === "ts-regression" &&
      !error.message.includes("user-") &&
      !error.message.includes("6530"),
  );
});

test("sets overflow once the retained bytes would pass maxRetainedBytes", () => {
  const small = index(
    [
      entry(100, 1, insertOp(NS, user(1))),
      entry(100, 2, insertOp(NS, user(2))),
    ],
    1024,
  );
  assert.equal(small.overflow, false);
  const tight = index(
    [
      entry(100, 1, insertOp(NS, user(1))),
      entry(100, 2, insertOp(NS, user(2))),
    ],
    user(1).length + 40,
  );
  assert.equal(tight.overflow, true);
  // A document past the bound is not retained, so it cannot be compared.
  assert.equal(touchOf(tight, NS, user(2)).state, "unresolved");
  assert.equal(touchOf(tight, NS, user(2)).doc, null);
});

test("an empty window has no last ts", () => {
  const idx = index([]);
  assert.equal(idx.lastTs, null);
  assert.equal(idx.entries, 0);
  assert.equal(idx.overflow, false);
});

test("scoped to one database, other databases' writes and commands are ignored", () => {
  const indexer = windowIndexer({ database: "app" });
  for (const e of [
    entry(100, 1, insertOp("shop.users", user(50))),
    entry(100, 2, deleteOp("shop.users", keyOf(user(51)))),
    applyOpsEntry(100, 3, [insertOp("shop.orders", user(52)), insertOp(NS, user(53))]),
    entry(100, 4, commandOp("shop", doc(str("drop", "users")))),
    entry(100, 5, commandOp("shop", doc(int32("dropDatabase", 1)))),
    entry(100, 6, commandOp("shop", doc(str("renameCollection", "shop.a"), str("to", "shop.b")))),
  ]) {
    indexer.add(e);
  }
  const idx = indexer.finish();
  assert.deepEqual([...idx.touched.keys()], [NS]);
  assert.equal(touchOf(idx, NS, user(53)).state, "present");
  assert.equal(idx.unresolvedNamespaces.size, 0);
  assert.equal(idx.unresolvedDatabases.size, 0);
  assert.equal(idx.entries, 6);
});

test("a rename into the compared database leaves its target unresolved, whatever the source database", () => {
  for (const source of ["shop", "admin"]) {
    const indexer = windowIndexer({ database: "app" });
    indexer.add(
      entry(100, 1, commandOp(source, doc(str("renameCollection", `${source}.tmp`), str("to", "app.users")))),
    );
    const idx = indexer.finish();
    assert.deepEqual([...idx.unresolvedNamespaces], ["app.users"], source);
    assert.equal(idx.namespaceUnresolved("app.users"), true);
  }
});

test("a transaction chain broken in another database still counts: its unseen chunks may touch this one", () => {
  const indexer = windowIndexer({ database: "app" });
  indexer.add(
    applyOpsEntry(100, 1, [insertOp("shop.users", user(54))], link(6, 1n, { t: 99, i: 9 })),
  );
  assert.equal(indexer.finish().brokenTransactions, 1);
});

test("an invalid database scope is refused", () => {
  for (const database of ["", "admin", "local", "a.b", "a b"]) {
    assert.throws(() => windowIndexer({ database }), RangeError, JSON.stringify(database));
  }
});
