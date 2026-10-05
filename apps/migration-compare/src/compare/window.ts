// The dump window of a `mongodump --oplog` archive (#3017 K3).
//
// mongodump reads each collection at some moment between the oplog's first
// and last entry, so the dumped documents are fuzzy within that window. The
// archive's own oplog bounds every write the dump may have missed (plan
// section 14.2-A, probe 6). The truth at T0, the last entry's ts, is the dump
// with the window's last write per document laid over it. This module indexes
// that last write per (namespace, key) from raw oplog bytes, without decoding
// a document:
//   - 'i' gives present(o), keyed by o._id;
//   - 'u' keyed by o2._id gives present(o) when o is a whole replacement (no
//     '$'-prefixed top-level name, so no $v either), with its _id moved to
//     the front as mongod stores it (idFirst; probed on 8.0.28: a pipeline
//     update that reorders _id logs it where the pipeline put it). Otherwise
//     o is a delta, replayed exactly (packages/data-model/src/oplog/
//     v2-delta.ts) onto the document the window already holds for the key,
//     in log order, so a delta after an in-window insert, replacement or
//     replayed delta is present. Its base must be the window's own: with
//     none, or an unresolved or absent one, the base would be the dumped
//     document, which mongodump read at an unknown point of the window, so
//     the key stays unresolved. A delta the applier refuses, or whose result
//     does not keep the entry's key, is unresolved as well. Deltas are
//     counted value-free: seen, applied, without a pre-image and refused;
//   - 'd' gives absent;
//   - the nested ops of an applyOps command apply in array order with the
//     parent's ts;
//   - a multi-entry transaction (probed on 8.0.28) is logged as applyOps
//     entries with partialTxn in `o`, then one applyOps entry without it that
//     commits them all. Each entry carries the session's lsid, the txnNumber
//     and prevOpTime, which points at the ts of the transaction's previous
//     entry (Timestamp(0, 0) on the first). The chunks are staged per
//     (lsid, txnNumber) and applied, in order, when the committing entry
//     arrives with an unbroken chain, so a committed transaction is exact.
//     A chain the window does not hold from its first entry (it began before
//     the window, has a gap, or lacks the fields) is a broken transaction:
//     every key it touches is unresolved and brokenTransactions counts it.
//     Chunks still staged at the end belong to a transaction that did not
//     commit by T0; their keys are unresolved and openTransactions counts
//     them. A prepared transaction (prepare in `o`) leaves every key it and
//     its staged chunks touch unresolved;
//   - a retryable batched write (an insertMany with retryable writes on) is
//     logged as applyOps entries with the session's lsid and txnNumber, a
//     prevOpTime chain like a transaction's, `multiOpType: 1` (MongoDB's
//     "applied separately") and no partialTxn (probed on 8.0.28: 500
//     documents of 16 KiB took 32 such entries, each but the first chained to
//     the entry before it). Every such entry is a committed write in its own
//     right, so its ops apply at once, with no chain check and no staging,
//     wherever the batch began. partialTxn or prepare on the same entry wins:
//     it is then treated as a transaction entry;
//   - drop, renameCollection, dropDatabase, convertToCapped and emptycapped
//     on a user namespace leave the whole namespace (or database)
//     unresolved; a rename counts for its source and its target namespace,
//     whatever database the entry is logged in; 'n' and every other command
//     are ignored.
// The last op by ts wins. The admin, config and local databases are skipped,
// and with a `database` scope (./database.ts) so is every other database:
// their writes and commands are ignored. A broken transaction is counted
// whatever database its visible ops touch, because its unseen chunks may
// have touched the scoped one. Errors carry a code only.

import {
  compareTs,
  oplogMarkers,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import {
  BSON_TYPE,
  walkDocument,
  type BsonElement,
} from "../../../../packages/data-model/src/bson-walk.ts";
import {
  applyV2Delta,
  idFirst,
  V2DeltaError,
} from "../../../../packages/data-model/src/oplog/v2-delta.ts";
import { isUserDatabase, SYSTEM_DATABASES } from "./database.ts";
import { documentKeyOf, keyHex } from "./key.ts";

const DEFAULT_MAX_RETAINED_BYTES = 64 * 1024 * 1024;
/** applyOps inside applyOps is legal; deeper nesting than this is refused. */
const MAX_NESTING = 4;
const DOLLAR = 0x24;

export type WindowState = "present" | "absent" | "unresolved";

/** The window's last word on one document. */
export interface WindowTouch {
  /** The {_id} key document (see ./key.ts). */
  readonly key: Uint8Array;
  readonly state: WindowState;
  /** The document at T0 when present; null otherwise. */
  readonly doc: Uint8Array | null;
}

export interface WindowIndex {
  /** Top-level oplog entries seen. */
  readonly entries: number;
  /** Transactions whose chain the window does not hold from its start. */
  readonly brokenTransactions: number;
  /** Transactions with staged chunks and no commit by the last entry. */
  readonly openTransactions: number;
  /** The last entry's ts: the archive's T0. Null for an empty window. */
  readonly lastTs: OplogTs | null;
  /** True when a document could not be retained within maxRetainedBytes. */
  readonly overflow: boolean;
  /** In-scope update entries whose o is a delta, not a whole document. */
  readonly deltas: number;
  /** Deltas replayed exactly onto the document the window held. */
  readonly deltasApplied: number;
  /** Deltas whose key the window held no document for: the base is the dump. */
  readonly deltasWithoutPreImage: number;
  /**
   * Deltas the applier refused, or whose result lost the entry's key. The
   * rest of `deltas` belong to transactions the window could not commit, or
   * were dropped past maxRetainedBytes before their commit.
   */
  readonly deltasRefused: number;
  readonly retainedBytes: number;
  /** Namespace, then keyHex, to the last write. */
  readonly touched: ReadonlyMap<string, ReadonlyMap<string, WindowTouch>>;
  readonly unresolvedNamespaces: ReadonlySet<string>;
  readonly unresolvedDatabases: ReadonlySet<string>;
  namespaceUnresolved(ns: string): boolean;
}

export type WindowErrorCode =
  "ts-regression" | "entry-without-id" | "malformed-entry" | "nesting-too-deep";

/** A window the compare cannot index. The message is the code alone. */
export class WindowError extends Error {
  readonly code: WindowErrorCode;

  constructor(code: WindowErrorCode) {
    super(code);
    this.name = "WindowError";
    this.code = code;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NAME = {
  op: encoder.encode("op"),
  ns: encoder.encode("ns"),
  o: encoder.encode("o"),
  o2: encoder.encode("o2"),
  applyOps: encoder.encode("applyOps"),
  partialTxn: encoder.encode("partialTxn"),
  prepare: encoder.encode("prepare"),
  to: encoder.encode("to"),
  lsid: encoder.encode("lsid"),
  txnNumber: encoder.encode("txnNumber"),
  prevOpTime: encoder.encode("prevOpTime"),
  multiOpType: encoder.encode("multiOpType"),
  ts: encoder.encode("ts"),
} as const;

/** MongoDB's MultiOplogEntryType kApplyOpsAppliedSeparately. */
const APPLIED_SEPARATELY = 1;

function nameIs(bytes: Uint8Array, el: BsonElement, name: Uint8Array): boolean {
  if (el.nameEnd - el.nameStart !== name.length) return false;
  for (let k = 0; k < name.length; k += 1) {
    if (bytes[el.nameStart + k] !== name[k]) return false;
  }
  return true;
}

const find = (
  bytes: Uint8Array,
  elements: readonly BsonElement[],
  name: Uint8Array,
) => elements.find((el) => nameIs(bytes, el, name));

/** A string element's text: a namespace, an op code or a command target. */
function textOf(bytes: Uint8Array, el: BsonElement | undefined): string | null {
  if (el === undefined || el.type !== BSON_TYPE.string) return null;
  return decoder.decode(bytes.subarray(el.valueStart + 4, el.valueEnd - 1));
}

function documentOf(
  bytes: Uint8Array,
  el: BsonElement | undefined,
): Uint8Array | null {
  if (el === undefined || el.type !== BSON_TYPE.object) return null;
  return bytes.subarray(el.valueStart, el.valueEnd);
}

const dbOf = (ns: string): string => {
  const dot = ns.indexOf(".");
  return dot < 0 ? ns : ns.slice(0, dot);
};

/** A 'db.coll' namespace outside the system databases. */
const isUserNamespace = (ns: string): boolean => {
  const dot = ns.indexOf(".");
  return (
    dot > 0 && dot < ns.length - 1 && !SYSTEM_DATABASES.has(ns.slice(0, dot))
  );
};

/**
 * What a write leaves: a WindowState, or a delta whose `doc` is its `o`
 * until it is replayed onto the key's previous state.
 */
type WriteState = WindowState | "delta";

interface Retained<S extends WriteState = WindowState> {
  readonly key: Uint8Array;
  readonly state: S;
  readonly doc: Uint8Array | null;
  readonly cost: number;
}

/** One write of a staged transaction chunk, in log order. */
interface Staged extends Retained<WriteState> {
  readonly ns: string;
}

/** The chunks of one transaction seen so far. */
interface OpenTransaction {
  /** The ts of the transaction's last entry, which the next one points at. */
  lastTs: OplogTs;
  writes: Staged[];
}

/** Where a decoded write goes: the index itself, or a transaction's stage. */
type Sink = (
  ns: string,
  key: Uint8Array,
  state: WriteState,
  doc: Uint8Array | null,
) => void;

const ZERO_TS: OplogTs = Object.freeze({ t: 0, i: 0 });

/** A Timestamp element's value: the increment, then the seconds. */
function timestampOf(bytes: Uint8Array, el: BsonElement | undefined): OplogTs | null {
  if (el === undefined || el.type !== BSON_TYPE.timestamp) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    t: view.getUint32(el.valueStart + 4, true),
    i: view.getUint32(el.valueStart, true),
  };
}

/** True when the entry's top-level multiOpType is the Int32 1. */
function appliedSeparately(
  entry: Uint8Array,
  elements: readonly BsonElement[],
): boolean {
  const el = find(entry, elements, NAME.multiOpType);
  if (el === undefined || el.type !== BSON_TYPE.int) return false;
  const view = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
  return view.getInt32(el.valueStart, true) === APPLIED_SEPARATELY;
}

/**
 * The transaction an applyOps entry belongs to: its (lsid, txnNumber) as an
 * in-memory map key, and its prevOpTime.ts. Null when a field is missing or
 * of another type. The key spells the session id, so it never leaves this
 * module.
 */
function transactionOf(
  entry: Uint8Array,
  elements: readonly BsonElement[],
): { readonly id: string; readonly prevTs: OplogTs } | null {
  const lsid = find(entry, elements, NAME.lsid);
  const txnNumber = find(entry, elements, NAME.txnNumber);
  const prevOpTime = find(entry, elements, NAME.prevOpTime);
  if (
    lsid === undefined ||
    txnNumber === undefined ||
    prevOpTime === undefined ||
    lsid.type !== BSON_TYPE.object ||
    txnNumber.type !== BSON_TYPE.long ||
    prevOpTime.type !== BSON_TYPE.object
  ) {
    return null;
  }
  const prev = entry.subarray(prevOpTime.valueStart, prevOpTime.valueEnd);
  const prevTs = timestampOf(prev, find(prev, walkDocument(prev), NAME.ts));
  if (prevTs === null) return null;
  const hex = (el: BsonElement) =>
    Buffer.from(entry.subarray(el.valueStart, el.valueEnd)).toString("hex");
  return { id: `${hex(lsid)}:${hex(txnNumber)}`, prevTs };
}

export function windowIndexer(
  options: {
    readonly maxRetainedBytes?: number;
    /** Index only this user database; default every user database. */
    readonly database?: string;
  } = {},
): { add(entry: Uint8Array): void; finish(): WindowIndex } {
  const maxRetainedBytes =
    options.maxRetainedBytes ?? DEFAULT_MAX_RETAINED_BYTES;
  if (!Number.isSafeInteger(maxRetainedBytes) || maxRetainedBytes < 0) {
    throw new RangeError("max-retained-bytes-invalid");
  }
  const database = options.database;
  if (database !== undefined && !isUserDatabase(database)) {
    throw new RangeError("database-invalid");
  }
  const databaseInScope = (db: string): boolean =>
    database === undefined ? !SYSTEM_DATABASES.has(db) : db === database;
  const inScope = (ns: string): boolean =>
    isUserNamespace(ns) && databaseInScope(dbOf(ns));
  const touched = new Map<string, Map<string, Retained>>();
  const deltaCounts = { seen: 0, applied: 0, withoutPreImage: 0, refused: 0 };
  const unresolvedNamespaces = new Set<string>();
  const unresolvedDatabases = new Set<string>();
  const open = new Map<string, OpenTransaction>();
  let entries = 0;
  let lastTs: OplogTs | null = null;
  let overflow = false;
  let retainedBytes = 0;
  let brokenTransactions = 0;

  /** The write as retained: past the bound a document is dropped. */
  const retain = <S extends WriteState>(
    key: Uint8Array,
    state: S,
    doc: Uint8Array | null,
  ): Retained<S | "unresolved"> => {
    const cost = key.length + (doc?.length ?? 0);
    if (retainedBytes + cost > maxRetainedBytes) {
      // Past the bound the document is not kept, so it cannot be compared.
      overflow = true;
      if (doc !== null) {
        retainedBytes += key.length;
        return { key, state: "unresolved", doc: null, cost: key.length };
      }
    }
    retainedBytes += cost;
    return { key, state, doc, cost };
  };

  /**
   * A delta's result: the post-image of the key's previous state when the
   * window holds that document and the applier replays the delta exactly
   * with the key intact; unresolved otherwise. The delta is never guessed.
   */
  const replay = (
    hex: string,
    previous: Retained | undefined,
    o: Uint8Array,
  ): { state: WindowState; doc: Uint8Array | null } => {
    const unresolved = { state: "unresolved" as const, doc: null };
    if (previous?.state !== "present" || previous.doc === null) {
      deltaCounts.withoutPreImage += 1;
      return unresolved;
    }
    let post: Uint8Array;
    try {
      post = applyV2Delta(previous.doc, o);
    } catch (error) {
      if (!(error instanceof V2DeltaError)) throw error;
      deltaCounts.refused += 1;
      return unresolved;
    }
    const postKey = documentKeyOf(post);
    if (postKey === null || keyHex(postKey) !== hex) {
      deltaCounts.refused += 1;
      return unresolved;
    }
    deltaCounts.applied += 1;
    return { state: "present", doc: post };
  };

  const set: Sink = (ns, key, state, doc) => {
    let byKey = touched.get(ns);
    if (byKey === undefined) {
      byKey = new Map();
      touched.set(ns, byKey);
    }
    const hex = keyHex(key);
    const previous = byKey.get(hex);
    const write =
      state === "delta" ? replay(hex, previous, doc!) : { state, doc };
    if (previous !== undefined) retainedBytes -= previous.cost;
    byKey.set(hex, retain(key, write.state, write.doc));
  };

  const stageInto =
    (txn: OpenTransaction): Sink =>
    (ns, key, state, doc) => {
      txn.writes.push({ ns, ...retain(key, state, doc) });
    };

  /**
   * Moves a transaction's staged writes into the index, in log order, as
   * they are (committed) or unresolved. Their staged bytes are given back
   * first, so the move itself never overflows.
   */
  const release = (txn: OpenTransaction, committed: boolean) => {
    for (const write of txn.writes) retainedBytes -= write.cost;
    for (const write of txn.writes) {
      if (committed) set(write.ns, write.key, write.state, write.doc);
      else set(write.ns, write.key, "unresolved", null);
    }
    txn.writes = [];
  };

  const keyOrFail = (doc: Uint8Array | null): Uint8Array => {
    if (doc === null) throw new WindowError("malformed-entry");
    const key = documentKeyOf(doc);
    if (key === null) throw new WindowError("entry-without-id");
    return key;
  };

  const command = (
    db: string,
    o: Uint8Array,
    elements: readonly BsonElement[],
  ) => {
    const first = elements[0];
    if (first === undefined) return;
    const name = decoder.decode(o.subarray(first.nameStart, first.nameEnd));
    switch (name) {
      case "drop":
      case "convertToCapped":
      case "emptycapped": {
        if (!databaseInScope(db)) return;
        const collection = textOf(o, first);
        // A target the entry does not spell leaves the whole database open.
        if (collection === null) unresolvedDatabases.add(db);
        else unresolvedNamespaces.add(`${db}.${collection}`);
        return;
      }
      case "renameCollection": {
        // Either side may be in scope, whatever database logged the entry.
        for (const ns of [
          textOf(o, first),
          textOf(o, find(o, elements, NAME.to)),
        ]) {
          if (ns === null) {
            // An unspelled side could be anywhere: the scope is left open.
            if (database !== undefined) unresolvedDatabases.add(database);
            else if (databaseInScope(db)) unresolvedDatabases.add(db);
          } else if (inScope(ns)) {
            unresolvedNamespaces.add(ns);
          }
        }
        return;
      }
      case "dropDatabase":
        if (databaseInScope(db)) unresolvedDatabases.add(db);
        return;
      default:
        return;
    }
  };

  /** An applyOps command's array element, or null for any other entry. */
  const applyOpsOf = (
    op: Uint8Array,
    elements: readonly BsonElement[],
  ): { o: Uint8Array; inner: BsonElement[]; list: BsonElement } | null => {
    if (textOf(op, find(op, elements, NAME.op)) !== "c") return null;
    const o = documentOf(op, find(op, elements, NAME.o));
    if (o === null) throw new WindowError("malformed-entry");
    const inner = walkDocument(o);
    const list = find(o, inner, NAME.applyOps);
    if (list === undefined) return null;
    if (list.type !== BSON_TYPE.array) throw new WindowError("malformed-entry");
    return { o, inner, list };
  };

  /** The ops of an applyOps array, in array order, at `depth`. */
  const applyList = (
    applyOps: { o: Uint8Array; list: BsonElement },
    unfinished: boolean,
    depth: number,
    sink: Sink,
  ) => {
    const { o, list } = applyOps;
    const array = o.subarray(list.valueStart, list.valueEnd);
    for (const item of walkDocument(array)) {
      const nested = documentOf(array, item);
      if (nested === null) throw new WindowError("malformed-entry");
      apply(nested, unfinished, depth, sink);
    }
  };

  function apply(
    op: Uint8Array,
    unfinished: boolean,
    depth: number,
    sink: Sink,
  ): void {
    if (depth > MAX_NESTING) throw new WindowError("nesting-too-deep");
    const elements = walkDocument(op);
    const code = textOf(op, find(op, elements, NAME.op));
    const ns = textOf(op, find(op, elements, NAME.ns)) ?? "";
    const o = documentOf(op, find(op, elements, NAME.o));
    if (code === "c") {
      const applyOps = applyOpsOf(op, elements);
      if (applyOps !== null) {
        const { o: body, inner } = applyOps;
        const nestedUnfinished =
          unfinished ||
          find(body, inner, NAME.partialTxn) !== undefined ||
          find(body, inner, NAME.prepare) !== undefined;
        applyList(applyOps, nestedUnfinished, depth + 1, sink);
        return;
      }
      if (o === null) throw new WindowError("malformed-entry");
      command(dbOf(ns), o, walkDocument(o));
      return;
    }
    if (code !== "i" && code !== "u" && code !== "d") return;
    if (!inScope(ns)) return;
    if (code === "i") {
      const key = keyOrFail(o);
      if (unfinished) sink(ns, key, "unresolved", null);
      else sink(ns, key, "present", o!.slice());
    } else if (code === "u") {
      const key = keyOrFail(documentOf(op, find(op, elements, NAME.o2)));
      if (o === null) throw new WindowError("malformed-entry");
      const replacement = walkDocument(o).every(
        (el) => o[el.nameStart] !== DOLLAR,
      );
      if (!replacement) deltaCounts.seen += 1;
      if (unfinished) {
        sink(ns, key, "unresolved", null);
      } else if (!replacement) {
        // Replayed when it reaches the index: at once, or at its commit.
        sink(ns, key, "delta", o.slice());
      } else {
        // As stored: _id first. One without the entry's key is not exact.
        const stored = idFirst(o);
        const storedKey = stored === null ? null : documentKeyOf(stored);
        if (storedKey === null || keyHex(storedKey) !== keyHex(key)) {
          sink(ns, key, "unresolved", null);
        } else {
          sink(ns, key, "present", stored!.slice());
        }
      }
    } else {
      const key = keyOrFail(o);
      sink(ns, key, unfinished ? "unresolved" : "absent", null);
    }
  }

  /**
   * A top-level applyOps entry: a chunk is staged, a commit releases its
   * transaction's chunks, a prepare or a broken chain leaves them unresolved.
   */
  const applyTransactional = (
    entry: Uint8Array,
    elements: readonly BsonElement[],
    applyOps: { o: Uint8Array; inner: BsonElement[]; list: BsonElement },
    ts: OplogTs,
    partialMarker: boolean,
  ) => {
    const { o, inner } = applyOps;
    const partial = partialMarker || find(o, inner, NAME.partialTxn) !== undefined;
    const prepare = find(o, inner, NAME.prepare) !== undefined;
    const txn = transactionOf(entry, elements);
    const staged = txn === null ? undefined : open.get(txn.id);
    if (txn !== null) open.delete(txn.id);
    // A chain is whole when this entry points at the transaction's last
    // staged entry, or at Timestamp(0, 0) when nothing is staged.
    const chained =
      txn !== null &&
      compareTs(txn.prevTs, staged?.lastTs ?? ZERO_TS) === 0;

    if (prepare) {
      if (staged !== undefined) release(staged, false);
      applyList(applyOps, true, 1, set);
      return;
    }
    if (!chained) {
      brokenTransactions += 1;
      if (staged !== undefined) release(staged, false);
      applyList(applyOps, true, 1, set);
      return;
    }
    if (partial) {
      const next = staged ?? { lastTs: ts, writes: [] };
      next.lastTs = ts;
      open.set(txn.id, next);
      applyList(applyOps, false, 1, stageInto(next));
      return;
    }
    if (staged !== undefined) release(staged, true);
    applyList(applyOps, false, 1, set);
  };

  return {
    add(entry: Uint8Array): void {
      const markers = oplogMarkers(entry);
      if (lastTs !== null && compareTs(markers.ts, lastTs) < 0) {
        throw new WindowError("ts-regression");
      }
      entries += 1;
      lastTs = markers.ts;
      const elements = walkDocument(entry);
      const applyOps = applyOpsOf(entry, elements);
      if (applyOps === null) {
        apply(entry, markers.partialTxn, 0, set);
        return;
      }
      const marked =
        markers.partialTxn ||
        find(applyOps.o, applyOps.inner, NAME.partialTxn) !== undefined ||
        find(applyOps.o, applyOps.inner, NAME.prepare) !== undefined;
      const transactional =
        marked ||
        (find(entry, elements, NAME.lsid) !== undefined &&
          !appliedSeparately(entry, elements));
      if (transactional) {
        applyTransactional(entry, elements, applyOps, markers.ts, markers.partialTxn);
      } else {
        // A plain applyOps outside any session, or one entry of a retryable
        // batched write, applies at once.
        apply(entry, false, 0, set);
      }
    },
    finish(): WindowIndex {
      // Chunks of a transaction that did not commit by T0.
      const openTransactions = open.size;
      for (const txn of open.values()) release(txn, false);
      open.clear();
      const out = new Map<string, ReadonlyMap<string, WindowTouch>>();
      for (const [ns, byKey] of touched) {
        out.set(
          ns,
          new Map(
            [...byKey].map(([hex, { key, state, doc }]) => [
              hex,
              { key, state, doc },
            ]),
          ),
        );
      }
      const namespaces = new Set(unresolvedNamespaces);
      const databases = new Set(unresolvedDatabases);
      return {
        entries,
        brokenTransactions,
        openTransactions,
        lastTs,
        overflow,
        deltas: deltaCounts.seen,
        deltasApplied: deltaCounts.applied,
        deltasWithoutPreImage: deltaCounts.withoutPreImage,
        deltasRefused: deltaCounts.refused,
        retainedBytes,
        touched: out,
        unresolvedNamespaces: namespaces,
        unresolvedDatabases: databases,
        namespaceUnresolved: (ns: string) =>
          namespaces.has(ns) || databases.has(dbOf(ns)),
      };
    },
  };
}
