// The live side of the in-window delta verify (#3011). Oplog entries become
// LiveChange values, and a LiveSource reads them through injected ports.
// Nothing here opens a socket or starts mongod. A fenced production Mongo
// proof is a founder step, not this module.
//
// The oplog reader returns the tail it still holds, oldest entry first,
// through the newest, from any namespace. That tail proves the window when
// its oldest timestamp is at or before `since` and the reader does not
// report that the window rolled past `since`. Otherwise changesAfter
// rejects with LiveSourceError ("oplog-window-gap"). runDeltaVerify does
// not catch that rejection, so the run refuses instead of returning a
// verdict. Entries at or before `since` stay in the tail: they prove the
// window, and a transaction that commits later still needs their ops.
// Their own commits are not yielded.
//
// A rename with no destination rejects ("rename-destination-missing").
// A prepared transaction, or its commitTransaction entry, rejects
// ("oplog-entry-invalid"): the commit entry does not repeat the operations,
// and this module does not replay a prepare. An uncommitted partial chunk
// is not a change. Errors carry a code only.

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
import { documentKeyOf, keyHex } from "../compare/key.ts";
import type { LiveChange, LiveSource } from "./run-delta.ts";

export type LiveSourceErrorCode =
  /** The tail does not prove it holds every change after `since`. */
  | "oplog-window-gap"
  /** The oplog reader failed, or its result was not a tail. */
  | "oplog-read-failed"
  /** An entry, a chain or a command this source cannot list exactly. */
  | "oplog-entry-invalid"
  /** A renameCollection entry with no namespace destination. */
  | "rename-destination-missing"
  /** The document reader failed, or returned a value that is not bytes. */
  | "document-read-failed";

/** A live-source refusal. The message is the code alone. */
export class LiveSourceError extends Error {
  readonly code: LiveSourceErrorCode;

  constructor(code: LiveSourceErrorCode) {
    super(code);
    this.name = "LiveSourceError";
    this.code = code;
  }
}

/**
 * The oplog tail the reader still holds. `entries` is oldest first, through
 * the newest, and includes whatever namespace proves the window: a slice
 * filtered to one database can look gapped while the real oplog still
 * covers `since`.
 */
export interface OplogWindow {
  readonly entries: readonly Uint8Array[];
  /** The reader cannot prove this tail contains every change after `since`. */
  readonly rolledPast: boolean;
}

export interface OplogReader {
  read(database: string, since: OplogTs): Promise<OplogWindow>;
}

/** Live documents of one namespace, keyed by `keyHex`. Omit an absent key. */
export interface DocumentReader {
  read(
    ns: string,
    keys: readonly Uint8Array[],
  ): Promise<ReadonlyMap<string, Uint8Array>>;
}

const MAX_UINT32 = 0xffff_ffff;
/** applyOps inside applyOps is legal; deeper nesting than this is refused. */
const MAX_NESTING = 4;
const ZERO_TS: OplogTs = Object.freeze({ t: 0, i: 0 });
/** A database name: no '.', space, '$', '/', '\\', '"' or NUL. */
const DB_NAME = /^[^./\\ "$\x00]{1,63}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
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

interface TxnLink {
  /** lsid and txnNumber, hex of their raw bytes. Never leaves this module. */
  readonly id: string;
  readonly prevTs: OplogTs;
}

interface Decoded {
  readonly ts: OplogTs;
  readonly applyOps: boolean;
  readonly partial: boolean;
  readonly appliedSeparately: boolean;
  readonly abort: boolean;
  readonly txn: TxnLink | null;
  readonly changes: readonly LiveChange[];
}

interface OpenTxn {
  lastTs: OplogTs;
  changes: LiveChange[];
}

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

function fieldName(bytes: Uint8Array, el: BsonElement): string {
  try {
    return decoder.decode(bytes.subarray(el.nameStart, el.nameEnd));
  } catch {
    throw new LiveSourceError("oplog-entry-invalid");
  }
}

/** A string element's text, or null when the element is absent or not text. */
function textOf(bytes: Uint8Array, el: BsonElement | undefined): string | null {
  if (el === undefined || el.type !== BSON_TYPE.string) return null;
  try {
    const text = decoder.decode(
      bytes.subarray(el.valueStart + 4, el.valueEnd - 1),
    );
    if (text.includes("\u0000")) return null;
    return text;
  } catch {
    throw new LiveSourceError("oplog-entry-invalid");
  }
}

function documentOf(
  bytes: Uint8Array,
  el: BsonElement | undefined,
): Uint8Array | null {
  if (el === undefined || el.type !== BSON_TYPE.object) return null;
  return bytes.subarray(el.valueStart, el.valueEnd);
}

/** A Timestamp element's value: the increment, then the seconds. */
function timestampOf(
  bytes: Uint8Array,
  el: BsonElement | undefined,
): OplogTs | null {
  if (el === undefined || el.type !== BSON_TYPE.timestamp) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    t: view.getUint32(el.valueStart + 4, true),
    i: view.getUint32(el.valueStart, true),
  };
}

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
 * The transaction an applyOps entry belongs to. Null when a field is missing
 * or of another type. The id spells the session, so it never leaves this
 * module and never reaches an error.
 */
function transactionOf(
  entry: Uint8Array,
  elements: readonly BsonElement[],
): TxnLink | null {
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
    Buffer.from(
      entry.buffer,
      entry.byteOffset + el.valueStart,
      el.valueEnd - el.valueStart,
    ).toString("hex");
  return { id: `${hex(lsid)}:${hex(txnNumber)}`, prevTs };
}

const at = (ts: OplogTs): OplogTs => ({ t: ts.t, i: ts.i });

function splitNamespace(ns: string): { db: string; coll: string } | null {
  const dot = ns.indexOf(".");
  if (dot <= 0 || dot === ns.length - 1) return null;
  const db = ns.slice(0, dot);
  const coll = ns.slice(dot + 1);
  if (!DB_NAME.test(db)) return null;
  if (coll.length > 255 || coll.includes("\u0000") || coll.includes("$")) {
    return null;
  }
  return { db, coll };
}

function isCollection(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    !name.includes("\u0000") &&
    !name.includes("$")
  );
}

/** The database of a command entry's `db.$cmd` namespace. */
function commandDb(ns: string): string {
  const dot = ns.indexOf(".");
  if (dot <= 0 || ns.slice(dot + 1) !== "$cmd" || !DB_NAME.test(ns.slice(0, dot))) {
    throw new LiveSourceError("oplog-entry-invalid");
  }
  return ns.slice(0, dot);
}

function documentChange(
  code: "i" | "u" | "d",
  ns: string,
  op: Uint8Array,
  elements: readonly BsonElement[],
  o: Uint8Array | null,
  ts: OplogTs,
): LiveChange {
  if (splitNamespace(ns) === null || o === null) {
    throw new LiveSourceError("oplog-entry-invalid");
  }
  const keySource =
    code === "u" ? documentOf(op, find(op, elements, NAME.o2)) : o;
  if (keySource === null) throw new LiveSourceError("oplog-entry-invalid");
  const key = documentKeyOf(keySource);
  if (key === null) throw new LiveSourceError("oplog-entry-invalid");
  return { kind: "document", clusterTime: at(ts), ns, key };
}

function commandChanges(
  ns: string,
  o: Uint8Array,
  inner: readonly BsonElement[],
  ts: OplogTs,
): LiveChange[] {
  const first = inner[0];
  if (first === undefined) return [];
  const name = fieldName(o, first);
  switch (name) {
    case "drop":
    case "convertToCapped":
    case "emptycapped": {
      const db = commandDb(ns);
      const collection = textOf(o, first);
      if (collection === null || !isCollection(collection)) {
        throw new LiveSourceError("oplog-entry-invalid");
      }
      return [
        { kind: "namespace", clusterTime: at(ts), ns: `${db}.${collection}` },
      ];
    }
    case "renameCollection": {
      const from = textOf(o, first);
      const to = textOf(o, find(o, inner, NAME.to));
      if (from === null || splitNamespace(from) === null) {
        throw new LiveSourceError("oplog-entry-invalid");
      }
      // A rename with no destination cannot be listed at either end.
      if (to === null || splitNamespace(to) === null) {
        throw new LiveSourceError("rename-destination-missing");
      }
      return [{ kind: "namespace", clusterTime: at(ts), ns: from, to }];
    }
    case "dropDatabase":
      return [{ kind: "database", clusterTime: at(ts), database: commandDb(ns) }];
    case "commitTransaction":
    case "prepareTransaction":
      // The commit entry does not repeat the prepared operations.
      throw new LiveSourceError("oplog-entry-invalid");
    case "abortTransaction":
      return [];
    default:
      return [];
  }
}

/** The changes one operation document carries, at `ts`, including nested applyOps. */
function changesIn(op: Uint8Array, ts: OplogTs, depth: number): LiveChange[] {
  if (depth > MAX_NESTING) throw new LiveSourceError("oplog-entry-invalid");
  const elements = walkDocument(op);
  const code = textOf(op, find(op, elements, NAME.op));
  const ns = textOf(op, find(op, elements, NAME.ns)) ?? "";
  const o = documentOf(op, find(op, elements, NAME.o));
  if (code === "c") {
    if (o === null) throw new LiveSourceError("oplog-entry-invalid");
    const inner = walkDocument(o);
    const list = find(o, inner, NAME.applyOps);
    if (list !== undefined) {
      if (list.type !== BSON_TYPE.array) {
        throw new LiveSourceError("oplog-entry-invalid");
      }
      if (find(o, inner, NAME.prepare) !== undefined) {
        throw new LiveSourceError("oplog-entry-invalid");
      }
      const array = o.subarray(list.valueStart, list.valueEnd);
      const out: LiveChange[] = [];
      for (const item of walkDocument(array)) {
        const nested = documentOf(array, item);
        if (nested === null) throw new LiveSourceError("oplog-entry-invalid");
        out.push(...changesIn(nested, ts, depth + 1));
      }
      return out;
    }
    return commandChanges(ns, o, inner, ts);
  }
  if (code === "n") return [];
  if (code !== "i" && code !== "u" && code !== "d") {
    throw new LiveSourceError("oplog-entry-invalid");
  }
  return [documentChange(code, ns, op, elements, o, ts)];
}

function decode(entry: Uint8Array): Decoded {
  try {
    return decodeUnchecked(entry);
  } catch (error) {
    if (error instanceof LiveSourceError) throw error;
    throw new LiveSourceError("oplog-entry-invalid");
  }
}

function decodeUnchecked(entry: Uint8Array): Decoded {
  const markers = oplogMarkers(entry);
  const elements = walkDocument(entry);
  const op = textOf(entry, find(entry, elements, NAME.op));
  const o = documentOf(entry, find(entry, elements, NAME.o));
  let applyOps = false;
  let partial = markers.partialTxn;
  let abort = false;
  if (op === "c" && o !== null) {
    const inner = walkDocument(o);
    if (find(o, inner, NAME.applyOps) !== undefined) {
      applyOps = true;
      if (find(o, inner, NAME.prepare) !== undefined) {
        throw new LiveSourceError("oplog-entry-invalid");
      }
      partial = partial || find(o, inner, NAME.partialTxn) !== undefined;
    } else {
      const first = inner[0];
      abort =
        first !== undefined && fieldName(o, first) === "abortTransaction";
    }
  }
  return {
    ts: at(markers.ts),
    applyOps,
    partial,
    appliedSeparately: appliedSeparately(entry, elements),
    abort,
    txn: transactionOf(entry, elements),
    changes: changesIn(entry, markers.ts, 0),
  };
}

function restamp(change: LiveChange, ts: OplogTs): LiveChange {
  const clusterTime = at(ts);
  if (change.kind === "document") {
    return { kind: "document", clusterTime, ns: change.ns, key: change.key };
  }
  if (change.kind === "namespace") {
    return change.to === undefined
      ? { kind: "namespace", clusterTime, ns: change.ns }
      : { kind: "namespace", clusterTime, ns: change.ns, to: change.to };
  }
  return { kind: "database", clusterTime, database: change.database };
}

/**
 * Every change the entries commit, in commit order. A partial chunk is held
 * until the entry that commits it, and those ops take the commit's
 * timestamp. A broken chain, a prepare, or a malformed entry rejects.
 * An open chunk at the end has not committed, so it is not a change.
 */
export function liveChangesFromOplog(
  entries: readonly Uint8Array[],
): readonly LiveChange[] {
  const open = new Map<string, OpenTxn>();
  const out: LiveChange[] = [];
  let lastTs: OplogTs | null = null;
  for (const entry of entries) {
    if (!(entry instanceof Uint8Array)) {
      throw new LiveSourceError("oplog-entry-invalid");
    }
    const decoded = decode(entry);
    if (lastTs !== null && compareTs(decoded.ts, lastTs) < 0) {
      throw new LiveSourceError("oplog-entry-invalid");
    }
    lastTs = decoded.ts;
    if (decoded.abort) {
      // An abort commits nothing. Drop whatever chunks of it the tail held.
      if (decoded.txn !== null) open.delete(decoded.txn.id);
      continue;
    }
    if (!decoded.applyOps) {
      out.push(...decoded.changes);
      continue;
    }
    // A retryable batched write commits each entry on its own. partialTxn
    // on the same entry is a transaction chunk, not a batch.
    const separate = decoded.appliedSeparately && !decoded.partial;
    const transactional = decoded.partial || (decoded.txn !== null && !separate);
    if (!transactional) {
      out.push(...decoded.changes);
      continue;
    }
    if (decoded.txn === null) throw new LiveSourceError("oplog-entry-invalid");
    const staged = open.get(decoded.txn.id);
    const expected = staged?.lastTs ?? ZERO_TS;
    if (compareTs(decoded.txn.prevTs, expected) !== 0) {
      throw new LiveSourceError("oplog-entry-invalid");
    }
    open.delete(decoded.txn.id);
    if (decoded.partial) {
      open.set(decoded.txn.id, {
        lastTs: decoded.ts,
        changes: [...(staged?.changes ?? []), ...decoded.changes],
      });
      continue;
    }
    const committed = [...(staged?.changes ?? []), ...decoded.changes];
    for (const change of committed) out.push(restamp(change, decoded.ts));
  }
  return out;
}

function isUint32(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isInteger(n) &&
    n >= 0 &&
    n <= MAX_UINT32
  );
}

function assertSince(since: OplogTs): void {
  if (
    typeof since !== "object" ||
    since === null ||
    !isUint32(since.t) ||
    !isUint32(since.i)
  ) {
    throw new LiveSourceError("oplog-entry-invalid");
  }
}

function isWindow(value: unknown): value is OplogWindow {
  if (typeof value !== "object" || value === null) return false;
  const window = value as OplogWindow;
  return (
    Array.isArray(window.entries) &&
    (window.rolledPast === true || window.rolledPast === false)
  );
}

async function readTail(
  reader: OplogReader,
  database: string,
  since: OplogTs,
): Promise<OplogWindow> {
  try {
    const window = await reader.read(database, since);
    if (!isWindow(window)) throw new LiveSourceError("oplog-read-failed");
    if (window.entries.some((entry) => !(entry instanceof Uint8Array))) {
      throw new LiveSourceError("oplog-read-failed");
    }
    return window;
  } catch (error) {
    if (error instanceof LiveSourceError) throw error;
    throw new LiveSourceError("oplog-read-failed");
  }
}

function affects(database: string, change: LiveChange): boolean {
  if (change.kind === "database") return change.database === database;
  if (change.kind === "document") {
    return splitNamespace(change.ns)?.db === database;
  }
  return (
    splitNamespace(change.ns)?.db === database ||
    (change.to !== undefined && splitNamespace(change.to)?.db === database)
  );
}

async function changesAfter(
  reader: OplogReader,
  database: string,
  since: OplogTs,
): Promise<readonly LiveChange[]> {
  if (typeof database !== "string" || !DB_NAME.test(database)) {
    throw new LiveSourceError("oplog-entry-invalid");
  }
  assertSince(since);
  const window = await readTail(reader, database, since);
  // The reader's own word, before any entry is decoded.
  if (window.rolledPast || window.entries.length === 0) {
    throw new LiveSourceError("oplog-window-gap");
  }
  let oldest: OplogTs;
  try {
    oldest = oplogMarkers(window.entries[0]!).ts;
  } catch {
    throw new LiveSourceError("oplog-entry-invalid");
  }
  // The oldest retained entry is already past `since`: the window rolled.
  if (compareTs(oldest, since) > 0) {
    throw new LiveSourceError("oplog-window-gap");
  }
  const committed = liveChangesFromOplog(window.entries);
  return committed.filter(
    (change) =>
      compareTs(change.clusterTime, since) > 0 && affects(database, change),
  );
}

function isByteMap(value: unknown): value is ReadonlyMap<string, Uint8Array> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { get?: unknown }).get === "function"
  );
}

async function readDocuments(
  reader: DocumentReader,
  ns: string,
  keys: readonly Uint8Array[],
): Promise<ReadonlyMap<string, Uint8Array>> {
  if (typeof ns !== "string" || keys.some((key) => !(key instanceof Uint8Array))) {
    throw new LiveSourceError("document-read-failed");
  }
  let found: ReadonlyMap<string, Uint8Array>;
  try {
    const read = await reader.read(ns, keys);
    if (!isByteMap(read)) throw new LiveSourceError("document-read-failed");
    found = read;
  } catch (error) {
    if (error instanceof LiveSourceError) throw error;
    throw new LiveSourceError("document-read-failed");
  }
  const out = new Map<string, Uint8Array>();
  for (const key of keys) {
    const hex = keyHex(key);
    let doc: unknown;
    try {
      doc = found.get(hex);
    } catch {
      throw new LiveSourceError("document-read-failed");
    }
    if (doc === undefined) continue;
    if (!(doc instanceof Uint8Array)) {
      throw new LiveSourceError("document-read-failed");
    }
    out.set(hex, doc);
  }
  return out;
}

/** A LiveSource over an oplog reader and a document reader. No driver. */
export function oplogLiveSource(ports: {
  readonly oplog: OplogReader;
  readonly documents: DocumentReader;
}): LiveSource {
  return {
    async *changesAfter(database, since) {
      for (const change of await changesAfter(ports.oplog, database, since)) {
        yield change;
      }
    },
    documents(ns, keys) {
      return readDocuments(ports.documents, ns, keys);
    },
  };
}
