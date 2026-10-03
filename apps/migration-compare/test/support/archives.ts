// Synthetic `mongodump --gzip --archive --oplog` streams and raw.docs seeding
// for the K3 compare tests (#3017). It wraps the #3046 archive writer and the
// relation v1 raw-BSON writer from packages/data-model, so every byte of a
// document and an oplog entry is under the test's control. Nothing here is a
// real dump or real data.

import { createHash } from "node:crypto";

import {
  archiveBytes,
  gzip,
  stream,
} from "../../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  binary,
  bool,
  doc,
  element,
  int32,
  int64,
  str,
  timestamp,
} from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { documentKeyOf } from "../../src/compare/key.ts";
import type { SqlQueryable } from "../../src/sql/session.ts";

export {
  arr,
  binary,
  bool,
  doc,
  double,
  int32,
  int64,
  objectId,
  str,
  sub,
} from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

const OBJECT = 0x03;
const ARRAY = 0x04;

/** An embedded document element holding `bytes` verbatim. */
export const embed = (name: string, bytes: Uint8Array): Uint8Array =>
  element(OBJECT, name, bytes);

/** One collection of the archive, with its documents in stream order. */
export interface ArchiveCollection {
  readonly db: string;
  readonly collection: string;
  readonly docs: readonly Uint8Array[];
}

/**
 * The gzip bytes of a mongodump archive: every collection's documents, then
 * the --oplog entries, then an EOF for each, as mongodump writes them.
 */
export function archiveOf(
  collections: readonly ArchiveCollection[],
  oplog: readonly Uint8Array[] = [],
): Uint8Array {
  const blocks = [
    ...collections.map(({ db, collection, docs }) => ({
      db,
      collection,
      docs,
    })),
    ...(oplog.length === 0
      ? []
      : [{ db: "", collection: "oplog", docs: oplog }]),
  ];
  return gzip(
    archiveBytes({
      namespaces: collections.map(({ db, collection }) => ({ db, collection })),
      blocks: [
        ...blocks,
        ...blocks.map(({ db, collection }) => ({
          db,
          collection,
          eof: true as const,
        })),
      ],
    }),
  );
}

/** The archive as a byte stream in `size`-byte chunks, so frames straddle. */
export const archiveStream = (bytes: Uint8Array, size = 257) =>
  stream(bytes, size);

const tsBits = (t: number, i: number) => (BigInt(t) << 32n) | BigInt(i);

/** A nested operation of an applyOps array, or the body of a CRUD entry. */
export interface OpSpec {
  readonly op: "i" | "u" | "d" | "c" | "n";
  readonly ns: string;
  readonly o: Uint8Array;
  readonly o2?: Uint8Array;
}

function opElements(spec: OpSpec): Uint8Array[] {
  return [
    str("op", spec.op),
    str("ns", spec.ns),
    embed("o", spec.o),
    ...(spec.o2 === undefined ? [] : [embed("o2", spec.o2)]),
  ];
}

/** A top-level oplog entry at ts (t, i). */
export const entry = (t: number, i: number, spec: OpSpec): Uint8Array =>
  doc(timestamp("ts", tsBits(t, i)), ...opElements(spec));

export const insertOp = (ns: string, o: Uint8Array): OpSpec => ({
  op: "i",
  ns,
  o,
});

/** A replacement update: `o` is the whole new document. */
export const replaceOp = (ns: string, o: Uint8Array): OpSpec => ({
  op: "u",
  ns,
  o,
  o2: keyOf(o),
});

/** A $v:2 delta update of the document whose key is `key`. */
export const deltaOp = (ns: string, key: Uint8Array): OpSpec => ({
  op: "u",
  ns,
  o: doc(int32("$v", 2), embed("diff", doc(embed("u", doc(int32("n", 9)))))),
  o2: key,
});

export const deleteOp = (ns: string, key: Uint8Array): OpSpec => ({
  op: "d",
  ns,
  o: key,
});

export const commandOp = (db: string, o: Uint8Array): OpSpec => ({
  op: "c",
  ns: `${db}.$cmd`,
  o,
});

export const noopOp = (): OpSpec => ({
  op: "n",
  ns: "",
  o: doc(str("msg", "periodic noop")),
});

function applyOpsArray(ops: readonly OpSpec[]): Uint8Array {
  return element(
    ARRAY,
    "applyOps",
    doc(
      ...ops.map((op, index) => embed(String(index), doc(...opElements(op)))),
    ),
  );
}

/**
 * The transaction fields of an applyOps entry, as a throwaway 8.0.28 mongod
 * writes them (probed 2026-10-03): `lsid` {id: UUID, uid: 32 bytes} and
 * `txnNumber` (int64) before `op`, and `prevOpTime` {ts, t} after `ts`. The
 * first entry of a transaction has prevOpTime.ts Timestamp(0, 0) and t -1;
 * every later entry points at the ts of the entry before it. A large
 * unprepared transaction is logged as applyOps entries with partialTxn: true
 * in `o`, then one applyOps entry without it that commits them all (its `o`
 * also holds a `count`, which the compare ignores and these fixtures omit);
 * an aborted unprepared transaction logs nothing.
 */
export interface TxnLink {
  /** Picks the session's lsid; equal numbers are the same session. */
  readonly session: number;
  readonly txnNumber: bigint;
  /** The previous entry of the same transaction; null for the first. */
  readonly prev: { readonly t: number; readonly i: number } | null;
}

function lsidOf(session: number): Uint8Array {
  const id = new Uint8Array(16).fill(0x11);
  id[15] = session;
  return embed(
    "lsid",
    doc(binary("id", 4, id), binary("uid", 0, new Uint8Array(32).fill(0x22))),
  );
}

function txnEntry(
  t: number,
  i: number,
  o: Uint8Array,
  txn: TxnLink | undefined,
  trailing: readonly Uint8Array[] = [],
): Uint8Array {
  if (txn === undefined) {
    return doc(
      timestamp("ts", tsBits(t, i)),
      str("op", "c"),
      str("ns", "admin.$cmd"),
      embed("o", o),
    );
  }
  const prev = txn.prev;
  return doc(
    lsidOf(txn.session),
    int64("txnNumber", txn.txnNumber),
    str("op", "c"),
    str("ns", "admin.$cmd"),
    embed("o", o),
    timestamp("ts", tsBits(t, i)),
    int64("t", 1n),
    embed(
      "prevOpTime",
      doc(
        timestamp("ts", prev === null ? 0n : tsBits(prev.t, prev.i)),
        int64("t", prev === null ? -1n : 1n),
      ),
    ),
    ...trailing,
  );
}

/**
 * A committing applyOps entry: a plain applyOps without `txn`, a one-entry
 * transaction with `txn.prev` null, or the last entry of a multi-entry
 * transaction with `txn.prev` set. A retryable batched write is
 * batchedWriteEntry.
 */
export const applyOpsEntry = (
  t: number,
  i: number,
  ops: readonly OpSpec[],
  txn?: TxnLink,
): Uint8Array =>
  txnEntry(t, i, doc(applyOpsArray(ops)), txn);

/**
 * One applyOps entry of a retryable batched write (insertMany with retryable
 * writes on), as a throwaway 8.0.28 mongod writes it (probed 2026-10-03): the
 * transaction fields above, then `multiOpType: 1` (Int32) after prevOpTime,
 * and no partialTxn. A large batch takes several entries with one txnNumber:
 * the first has prevOpTime.ts Timestamp(0, 0) and every later one points at
 * the entry before it, the same chain a transaction uses. The nested ops also
 * carry `ui`, `o2` and `stmtId`, which the compare ignores and these fixtures
 * omit. A non-retryable insertMany is a plain applyOps (applyOpsEntry without
 * `txn`).
 */
export const batchedWriteEntry = (
  t: number,
  i: number,
  ops: readonly OpSpec[],
  txn: TxnLink,
  multiOpType = 1,
): Uint8Array =>
  txnEntry(t, i, doc(applyOpsArray(ops)), txn, [int32("multiOpType", multiOpType)]);

/**
 * A batched-write entry that also carries partialTxn in `o`. 8.0.28 never
 * writes one; it pins that the transaction markers take precedence.
 */
export const partialTxnBatchedEntry = (
  t: number,
  i: number,
  ops: readonly OpSpec[],
  txn: TxnLink,
): Uint8Array =>
  txnEntry(t, i, doc(applyOpsArray(ops), bool("partialTxn", 1)), txn, [
    int32("multiOpType", 1),
  ]);

/** One entry of a multi-entry transaction, with partialTxn set in `o`. */
export const partialTxnEntry = (
  t: number,
  i: number,
  ops: readonly OpSpec[],
  txn?: TxnLink,
): Uint8Array =>
  txnEntry(t, i, doc(applyOpsArray(ops), bool("partialTxn", 1)), txn);

/** The applyOps entry of a prepared transaction, with prepare set in `o`. */
export const preparedTxnEntry = (
  t: number,
  i: number,
  ops: readonly OpSpec[],
  txn?: TxnLink,
): Uint8Array =>
  txnEntry(t, i, doc(applyOpsArray(ops), bool("prepare", 1)), txn);

/** The {_id} key document of `raw`; the fixtures always carry an _id. */
export function keyOf(raw: Uint8Array): Uint8Array {
  const key = documentKeyOf(raw);
  if (key === null) throw new Error("fixture document has no _id");
  return key;
}

/** One raw.docs row: the document under its key, at `clusterTime`. */
export interface SeedRow {
  readonly ns: string;
  readonly doc: Uint8Array;
  readonly key?: Uint8Array;
  readonly clusterTime?: bigint;
}

/** The (t << 32) | i int64 of an OplogTs, as raw.docs.cluster_time holds it. */
export const clusterTimeOf = (t: number, i: number): bigint => tsBits(t, i);

const TOKEN = Uint8Array.from([0x82, 0x01, 0x02]);

/** Inserts each row into raw.docs, keyed by its document's {_id}. */
export async function seedRawDocs(
  sql: SqlQueryable,
  rows: readonly SeedRow[],
): Promise<void> {
  for (const row of rows) {
    await sql.query(
      "INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        row.ns,
        row.key ?? keyOf(row.doc),
        row.doc,
        row.clusterTime ?? clusterTimeOf(100, 1),
        TOKEN,
        new Uint8Array(createHash("sha256").update(row.doc).digest()),
      ],
    );
  }
}
