// The injected-port LiveSource (#3011) on synthetic oplog entries. No mongod,
// no network, and no document value or connection string in an error.

import assert from "node:assert/strict";
import { inspect } from "node:util";
import { test } from "node:test";

import type { OplogTs } from "../../../packages/data-model/src/archive/index.ts";
import { keyHex } from "../src/compare/key.ts";
import type { LiveChange, LiveSource } from "../src/delta/run-delta.ts";
import {
  liveChangesFromOplog,
  LiveSourceError,
  oplogLiveSource,
  type DocumentReader,
  type LiveSourceErrorCode,
  type OplogReader,
} from "../src/delta/live-source.ts";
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
  partialTxnEntry,
  replaceOp,
  str,
} from "./support/archives.ts";

const SINCE: OplogTs = { t: 1000, i: 1 };
/** Planted in a document or a thrown reader error; a refusal must not carry it. */
const SENTINEL = "SENTINEL-value-9f3c";

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const user = (n: number) =>
  doc(objectId("_id", oid(n)), str("name", `user-${n}`));
const order = (n: number) => doc(int32("_id", n), int32("total", n));

/** A noop at `since`: proves the window and commits nothing. */
const proof = entry(SINCE.t, SINCE.i, noopOp());

function source(
  entries: readonly Uint8Array[],
  documents: DocumentReader["read"] = async () => new Map(),
  rolledPast = false,
): LiveSource {
  const oplog: OplogReader = {
    read: async () => ({ entries, rolledPast }),
  };
  return oplogLiveSource({ oplog, documents: { read: documents } });
}

async function changes(
  live: LiveSource,
  since: OplogTs = SINCE,
  database = "app",
): Promise<LiveChange[]> {
  const out: LiveChange[] = [];
  for await (const change of live.changesAfter(database, since)) out.push(change);
  return out;
}

function refusal(code: LiveSourceErrorCode) {
  return (error: unknown): boolean =>
    error instanceof LiveSourceError &&
    error.code === code &&
    error.message === code &&
    (error as { cause?: unknown }).cause === undefined &&
    !inspect(error).includes(SENTINEL);
}

const documentChange = (
  t: number,
  i: number,
  ns: string,
  d: Uint8Array,
): LiveChange => ({
  kind: "document",
  clusterTime: { t, i },
  ns,
  key: keyOf(d),
});

test("insert, update, replace and delete become document changes at their keys", async () => {
  const inserted = user(1);
  const replaced = user(2);
  const removed = user(3);
  const ops = [
    entry(1100, 1, insertOp("app.users", inserted)),
    entry(1100, 2, deltaOp("app.users", keyOf(inserted))),
    entry(1200, 1, replaceOp("app.orders", replaced)),
    entry(1300, 1, deleteOp("app.users", keyOf(removed))),
    entry(1400, 1, insertOp("shop.users", user(8))),
    entry(1500, 1, commandOp("app", doc(str("createIndexes", "users")))),
  ];
  const expected = [
    documentChange(1100, 1, "app.users", inserted),
    documentChange(1100, 2, "app.users", inserted),
    documentChange(1200, 1, "app.orders", replaced),
    documentChange(1300, 1, "app.users", removed),
  ];
  assert.deepEqual(liveChangesFromOplog(ops.slice(0, 4)), expected);
  const found = await changes(source([proof, ...ops]));
  assert.deepEqual(found, expected);
  assert.equal(
    found.some((change) => change.kind !== "database" && change.ns.startsWith("shop.")),
    false,
  );
});

test("a drop, convertToCapped or emptycapped is a namespace change", async () => {
  const cases = [
    ["drop", "users", doc(str("drop", "users"))],
    ["convertToCapped", "logs", doc(str("convertToCapped", "logs"), int32("size", 9))],
    ["emptycapped", "caps", doc(str("emptycapped", "caps"))],
  ] as const;
  for (const [, collection, body] of cases) {
    const found = await changes(
      source([proof, entry(1200, 1, commandOp("app", body))]),
    );
    assert.deepEqual(found, [
      { kind: "namespace", clusterTime: { t: 1200, i: 1 }, ns: `app.${collection}` },
    ]);
    assert.equal("to" in found[0]!, false);
  }
});

test("a rename yields its destination, and a rename with none is refused", async () => {
  const found = await changes(
    source([
      proof,
      entry(
        1200,
        1,
        commandOp("shop", doc(str("renameCollection", "shop.a"), str("to", "shop.b"))),
      ),
      entry(
        1200,
        2,
        commandOp(
          "admin",
          doc(str("renameCollection", "shop.kept"), str("to", "app.users")),
        ),
      ),
      entry(
        1200,
        3,
        commandOp("app", doc(str("renameCollection", "app.a"), str("to", "app.b"))),
      ),
    ]),
  );
  assert.deepEqual(found, [
    {
      kind: "namespace",
      clusterTime: { t: 1200, i: 2 },
      ns: "shop.kept",
      to: "app.users",
    },
    {
      kind: "namespace",
      clusterTime: { t: 1200, i: 3 },
      ns: "app.a",
      to: "app.b",
    },
  ]);

  const missing = entry(
    1200,
    1,
    commandOp("app", doc(str("renameCollection", "app.a"), str("note", SENTINEL))),
  );
  assert.equal(Buffer.from(missing).includes(Buffer.from(SENTINEL)), true);
  await assert.rejects(
    () => changes(source([proof, missing])),
    refusal("rename-destination-missing"),
  );
});

test("dropDatabase is a database change, and another database's drop is not yielded", async () => {
  const found = await changes(
    source([
      proof,
      entry(1200, 1, commandOp("shop", doc(int32("dropDatabase", 1)))),
      entry(1200, 2, commandOp("app", doc(int32("dropDatabase", 1)))),
    ]),
  );
  assert.deepEqual(found, [
    { kind: "database", clusterTime: { t: 1200, i: 2 }, database: "app" },
  ]);
});

test("an entry at or before since is excluded, and the next increment is kept", async () => {
  const before = user(1);
  const atSince = user(2);
  const after = user(3);
  const found = await changes(
    source([
      entry(SINCE.t, SINCE.i - 1, insertOp("app.users", before)),
      entry(SINCE.t, SINCE.i, insertOp("app.users", atSince)),
      entry(SINCE.t, SINCE.i + 1, insertOp("app.users", after)),
    ]),
  );
  assert.deepEqual(found, [
    documentChange(SINCE.t, SINCE.i + 1, "app.users", after),
  ]);
});

test("a window that starts after since, or that the reader calls rolled, is refused", async () => {
  const late = entry(
    SINCE.t,
    SINCE.i + 1,
    insertOp("app.users", doc(objectId("_id", oid(4)), str("name", SENTINEL))),
  );
  assert.equal(Buffer.from(late).includes(Buffer.from(SENTINEL)), true);
  await assert.rejects(() => changes(source([late])), refusal("oplog-window-gap"));
  await assert.rejects(
    () => changes(source([proof, late], async () => new Map(), true)),
    refusal("oplog-window-gap"),
  );
  await assert.rejects(() => changes(source([])), refusal("oplog-window-gap"));
});

test("a reader failure stays value-free", async () => {
  const oplog: OplogReader = {
    read: async () => {
      throw new Error(SENTINEL);
    },
  };
  const live = oplogLiveSource({
    oplog,
    documents: { read: async () => new Map() },
  });
  await assert.rejects(() => changes(live), refusal("oplog-read-failed"));
});

test("documents returns bytes by keyHex and omits a key the reader does not have", async () => {
  const present = user(1);
  const absent = user(2);
  const extra = user(9);
  let asked = 0;
  const live = source([], async (_ns, keys) => {
    asked = keys.length;
    const found = new Map<string, Uint8Array>();
    found.set(keyHex(keyOf(present)), present);
    found.set("extra-key", extra);
    return found;
  });
  const docs = await live.documents("app.users", [keyOf(present), keyOf(absent)]);
  assert.equal(asked, 2);
  assert.deepEqual([...docs.keys()], [keyHex(keyOf(present))]);
  assert.deepEqual(docs.get(keyHex(keyOf(present))), present);
  assert.equal(docs.has(keyHex(keyOf(absent))), false);
  assert.equal([...docs.values()].includes(extra), false);
});

test("a document-reader failure stays value-free", async () => {
  const live = source([], async () => {
    throw new Error(SENTINEL);
  });
  await assert.rejects(
    () => live.documents("app.users", [keyOf(user(1))]),
    refusal("document-read-failed"),
  );
});

test("a transaction's ops are yielded once, at the commit timestamp", async () => {
  const early = user(1);
  const late = user(2);
  const txn = { session: 3, txnNumber: 4n, prev: null as { t: number; i: number } | null };
  const partial = partialTxnEntry(900, 1, [insertOp("app.users", early)], txn);
  const commit = applyOpsEntry(1100, 1, [insertOp("app.users", late)], {
    session: 3,
    txnNumber: 4n,
    prev: { t: 900, i: 1 },
  });
  const stamped = (d: Uint8Array): LiveChange =>
    documentChange(1100, 1, "app.users", d);
  assert.deepEqual(liveChangesFromOplog([partial, commit]), [
    stamped(early),
    stamped(late),
  ]);
  // The partial entry is before `since`; the commit is after it, so both
  // ops belong to the window.
  const found = await changes(source([partial, commit]));
  assert.deepEqual(found, [stamped(early), stamped(late)]);

  const open = partialTxnEntry(1100, 1, [insertOp("app.users", user(5))], {
    session: 1,
    txnNumber: 1n,
    prev: null,
  });
  assert.deepEqual(await changes(source([proof, open])), []);

  const batch = batchedWriteEntry(
    1100,
    1,
    [insertOp("app.orders", order(7))],
    { session: 9, txnNumber: 1n, prev: { t: 1000, i: 1 } },
  );
  assert.deepEqual(await changes(source([proof, batch])), [
    documentChange(1100, 1, "app.orders", order(7)),
  ]);
});

test("a broken transaction chain is refused without the document value", async () => {
  const body = doc(objectId("_id", oid(6)), str("name", SENTINEL));
  const partial = partialTxnEntry(1100, 1, [insertOp("app.users", user(1))], {
    session: 1,
    txnNumber: 1n,
    prev: null,
  });
  const broken = applyOpsEntry(1100, 3, [insertOp("app.users", body)], {
    session: 1,
    txnNumber: 1n,
    prev: { t: 1100, i: 2 },
  });
  assert.equal(Buffer.from(broken).includes(Buffer.from(SENTINEL)), true);
  await assert.rejects(
    () => changes(source([proof, partial, broken])),
    refusal("oplog-entry-invalid"),
  );
});

test("an insert with no _id and a timestamp that goes backwards are refused", async () => {
  await assert.rejects(
    () =>
      changes(
        source([
          proof,
          entry(1200, 1, insertOp("app.users", doc(str("name", SENTINEL)))),
        ]),
      ),
    refusal("oplog-entry-invalid"),
  );
  await assert.rejects(
    () =>
      changes(
        source([
          proof,
          entry(SINCE.t, SINCE.i - 1, insertOp("app.users", user(1))),
        ]),
      ),
    refusal("oplog-entry-invalid"),
  );
});
