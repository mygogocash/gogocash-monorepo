// oplogMarkers against the oplog entry layouts mongod 8.0.28 writes. The
// layouts were probed on a throwaway 8.0.28 mongod for the migration compare
// (apps/migration-compare/src/compare/window.ts and its
// test/support/archives.ts): a multi-entry transaction is a run of applyOps
// command entries with `partialTxn: true` inside `o`, chained by lsid,
// txnNumber and prevOpTime, then one committing applyOps entry without it. A
// retryable batched write uses the same session fields and `multiOpType: 1`,
// and never carries partialTxn. Every byte here is synthetic.

import { describe, expect, it } from "vitest";

import { oplogMarkers } from "../../src/archive/index.ts";
import {
  arr,
  binary,
  bool,
  doc,
  int32,
  int64,
  str,
  sub,
  timestamp,
} from "../fixtures/raw-bson-writer";

const tsBits = (t: number, i: number): bigint => (BigInt(t) << 32n) | BigInt(i);

/** The session id: a UUID and a 32-byte user digest, as 8.0.28 writes it. */
const lsid = (): Uint8Array =>
  sub(
    "lsid",
    binary("id", 4, new Uint8Array(16).fill(0x11)),
    binary("uid", 0, new Uint8Array(32).fill(0x22)),
  );

/** One nested insert of an applyOps array, holding the user document `o`. */
const nestedInsert =
  (...o: Uint8Array[]) =>
  (index: string): Uint8Array =>
    sub(index, str("op", "i"), str("ns", "app.users"), sub("o", ...o));

/**
 * An applyOps command entry with the session fields, in the 8.0.28 field
 * order: lsid and txnNumber before op, prevOpTime after ts. `body` is the
 * content of `o`; `prev` is the previous entry of the same transaction, or
 * null for the first, whose prevOpTime.ts is Timestamp(0, 0).
 */
function sessionEntry(
  ts: readonly [number, number],
  prev: readonly [number, number] | null,
  body: readonly Uint8Array[],
  trailing: readonly Uint8Array[] = [],
): Uint8Array {
  return doc(
    lsid(),
    int64("txnNumber", 7n),
    str("op", "c"),
    str("ns", "admin.$cmd"),
    sub("o", ...body),
    timestamp("ts", tsBits(ts[0], ts[1])),
    int64("t", 1n),
    sub(
      "prevOpTime",
      timestamp("ts", prev === null ? 0n : tsBits(prev[0], prev[1])),
      int64("t", prev === null ? -1n : 1n),
    ),
    ...trailing,
  );
}

describe("oplogMarkers", () => {
  it("marks a multi-entry transaction's chunk by partialTxn inside o (8.0.28 layout)", () => {
    const chunk = sessionEntry(
      [100, 2],
      [100, 1],
      [arr("applyOps", nestedInsert(int32("_id", 1))), bool("partialTxn", 1)],
    );
    expect(oplogMarkers(chunk)).toEqual({
      // The top-level ts, never prevOpTime's nested one.
      ts: { t: 100, i: 2 },
      applyOps: true,
      partialTxn: true,
    });
  });

  it("does not mark the committing entry, nor a user field inside its ops", () => {
    const commit = sessionEntry(
      [100, 3],
      [100, 2],
      [
        arr("applyOps", nestedInsert(int32("_id", 2), bool("partialTxn", 1))),
        int32("count", 2),
      ],
    );
    expect(oplogMarkers(commit)).toEqual({
      ts: { t: 100, i: 3 },
      applyOps: true,
      partialTxn: false,
    });
  });

  it("ignores a top-level partialTxn: mongod reads it only inside o", () => {
    const noApplyOps = doc(
      timestamp("ts", tsBits(100, 4)),
      str("op", "c"),
      str("ns", "app.$cmd"),
      sub("o", str("create", "x")),
      bool("partialTxn", 1),
    );
    expect(oplogMarkers(noApplyOps)).toMatchObject({
      applyOps: false,
      partialTxn: false,
    });
    // The pre-fix synthetic layout's top-level half on its own.
    const topLevelOnly = doc(
      timestamp("ts", tsBits(100, 5)),
      str("op", "c"),
      str("ns", "admin.$cmd"),
      sub("o", arr("applyOps")),
      bool("partialTxn", 1),
    );
    expect(oplogMarkers(topLevelOnly)).toMatchObject({
      applyOps: true,
      partialTxn: false,
    });
  });

  it("never marks a command whose o holds partialTxn but no applyOps", () => {
    // isPartialTransaction needs both: a partialTxn without an applyOps batch
    // is not one chunk of a transaction.
    const command = sessionEntry(
      [100, 9],
      [100, 8],
      [int32("commitTransaction", 1), bool("partialTxn", 1)],
    );
    expect(oplogMarkers(command)).toEqual({
      ts: { t: 100, i: 9 },
      applyOps: false,
      partialTxn: false,
    });
  });

  it("never reads a user document's field as a marker", () => {
    const insert = doc(
      timestamp("ts", tsBits(100, 6)),
      str("op", "i"),
      str("ns", "app.users"),
      sub("o", int32("_id", 3), bool("partialTxn", 1)),
    );
    expect(oplogMarkers(insert)).toMatchObject({
      applyOps: false,
      partialTxn: false,
    });
  });

  it("never reads a user document holding applyOps and partialTxn as a command", () => {
    // Only a command entry (op "c") is an applyOps batch, as in mongod.
    const insert = doc(
      timestamp("ts", tsBits(100, 7)),
      str("op", "i"),
      str("ns", "app.users"),
      sub("o", int32("_id", 4), arr("applyOps"), bool("partialTxn", 1)),
    );
    expect(oplogMarkers(insert)).toMatchObject({
      applyOps: false,
      partialTxn: false,
    });
  });

  it("marks a retryable batched write as applyOps, never as partialTxn", () => {
    const batch = sessionEntry(
      [100, 8],
      null,
      [arr("applyOps", nestedInsert(int32("_id", 5)))],
      [int32("multiOpType", 1)],
    );
    expect(oplogMarkers(batch)).toEqual({
      ts: { t: 100, i: 8 },
      applyOps: true,
      partialTxn: false,
    });
  });
});
