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
  commandOp,
  deleteOp,
  deltaOp,
  doc,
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

test("a $v:2 delta update is unresolved: it needs a replay", () => {
  const idx = index([entry(100, 1, deltaOp(NS, keyOf(user(4))))]);
  assert.equal(touchOf(idx, NS, user(4)).state, "unresolved");
  assert.equal(touchOf(idx, NS, user(4)).doc, null);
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
