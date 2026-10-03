// Value-free decoding of one raw change event (#3020 S1).
//
// The stream delivers each event as raw BSON (stream.ts). This module reads
// the few top-level fields the grouper and the fold need, by element type and
// name, with the order-preserving walker from @gogocash/data-model. Document
// values (documentKey, fullDocument, updateDescription) and the resume token
// stay raw byte ranges; only operationType and the namespace are decoded to
// strings. The lsid is kept as the hex of its raw bytes, in memory only, as a
// grouping key.
//
// Every failure is a CaptureError whose message is its code alone: no value,
// id, namespace or byte offset reaches a message or a stack.

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import {
  BSON_TYPE,
  walkDocument,
  type BsonElement,
} from "../../../../packages/data-model/src/bson-walk.ts";
import { hexAt, int64At } from "../../../../packages/data-model/src/transform/bson-bytes.ts";

export type CaptureErrorCode =
  /** Bytes that are not one well-formed change event. */
  | "malformed-event"
  | "split-missing-fragment"
  | "split-out-of-order"
  | "split-of-mismatch"
  | "split-duplicate-field"
  | "split-not-a-fragment"
  /** A group past maxGroupEvents or maxGroupBytes. */
  | "group-too-large"
  /** A clusterTime below that of an earlier group. */
  | "cluster-time-regressed"
  /** A transaction key seen again after its group closed. */
  | "txn-reopened"
  /** A CRUD-shaped event (one with a documentKey) of an unknown type. */
  | "unknown-operation";

/** A capture failure. The message is the code only, never a value or an id. */
export class CaptureError extends Error {
  // A plain field, not a parameter property: Node's type stripping runs this file.
  readonly code: CaptureErrorCode;

  constructor(code: CaptureErrorCode) {
    super(code);
    this.name = "CaptureError";
    this.code = code;
  }
}

/** `splitEvent` of a `$changeStreamSplitLargeEvent` fragment. */
export interface SplitMarker {
  readonly fragment: number;
  readonly of: number;
}

/** The fields of one raw event that capture reads; null when absent. */
export interface DecodedEvent {
  /** The raw `_id` document: the event's resume token. */
  readonly token: Uint8Array;
  readonly operationType: string | null;
  readonly clusterTime: OplogTs | null;
  /** "db.coll", or "db" for a database-level event. */
  readonly ns: string | null;
  /** Hex of the raw lsid document. A grouping key, held in memory only. */
  readonly lsidKey: string | null;
  readonly txnNumber: bigint | null;
  readonly documentKey: Uint8Array | null;
  /** The raw post-image; a BSON null fullDocument is null too. */
  readonly fullDocument: Uint8Array | null;
  readonly updateDescription: Uint8Array | null;
  readonly split: SplitMarker | null;
  /** Top-level field names in stored order (split reassembly compares them). */
  readonly fields: readonly string[];
  /** Byte length of the raw event, or of all its fragments once reassembled. */
  readonly size: number;
}

const NAMES = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function malformed(): CaptureError {
  return new CaptureError("malformed-event");
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
  );
}

/** The elements of the document at `start`, with walker errors as malformed-event. */
export function elementsOf(bytes: Uint8Array, start = 0, depth = 0): BsonElement[] {
  try {
    return walkDocument(bytes, start, depth);
  } catch {
    // BsonWalkError carries an offset; the capture error carries the code only.
    throw malformed();
  }
}

/** An element's name, decoded as strict UTF-8. */
export function nameOf(bytes: Uint8Array, el: BsonElement): string {
  try {
    return NAMES.decode(bytes.subarray(el.nameStart, el.nameEnd));
  } catch {
    throw malformed();
  }
}

/** A string element's value, decoded as strict UTF-8. */
function stringOf(bytes: Uint8Array, el: BsonElement): string {
  if (el.type !== BSON_TYPE.string) throw malformed();
  try {
    return NAMES.decode(bytes.subarray(el.valueStart + 4, el.valueEnd - 1));
  } catch {
    throw malformed();
  }
}

function documentOf(bytes: Uint8Array, el: BsonElement): Uint8Array {
  if (el.type !== BSON_TYPE.object) throw malformed();
  return bytes.subarray(el.valueStart, el.valueEnd);
}

/** An int32 or int64 element as a bigint. */
function integerOf(bytes: Uint8Array, el: BsonElement): bigint {
  if (el.type === BSON_TYPE.int) return BigInt(uint32(bytes, el.valueStart) | 0);
  if (el.type === BSON_TYPE.long) return int64At(bytes, el.valueStart);
  throw malformed();
}

function namespaceOf(bytes: Uint8Array, el: BsonElement): string {
  if (el.type !== BSON_TYPE.object) throw malformed();
  let db: string | null = null;
  let coll: string | null = null;
  for (const inner of elementsOf(bytes, el.valueStart, 1)) {
    const name = nameOf(bytes, inner);
    if (name === "db") db = stringOf(bytes, inner);
    else if (name === "coll") coll = stringOf(bytes, inner);
  }
  if (db === null) throw malformed();
  return coll === null ? db : `${db}.${coll}`;
}

function splitOf(bytes: Uint8Array, el: BsonElement): SplitMarker {
  if (el.type !== BSON_TYPE.object) throw malformed();
  let fragment = 0;
  let of = 0;
  for (const inner of elementsOf(bytes, el.valueStart, 1)) {
    const name = nameOf(bytes, inner);
    if (name === "fragment") fragment = Number(integerOf(bytes, inner));
    else if (name === "of") of = Number(integerOf(bytes, inner));
  }
  if (fragment < 1 || of < 1) throw malformed();
  return { fragment, of };
}

/** Reads one raw change event. Throws CaptureError("malformed-event"). */
export function decodeEvent(bytes: Uint8Array): DecodedEvent {
  const elements = elementsOf(bytes);
  // The walker bounds the document by its own length prefix; the event must
  // be exactly that one document.
  if (uint32(bytes, 0) !== bytes.length) throw malformed();

  let token: Uint8Array | null = null;
  let operationType: string | null = null;
  let clusterTime: OplogTs | null = null;
  let ns: string | null = null;
  let lsidKey: string | null = null;
  let txnNumber: bigint | null = null;
  let documentKey: Uint8Array | null = null;
  let fullDocument: Uint8Array | null = null;
  let updateDescription: Uint8Array | null = null;
  let split: SplitMarker | null = null;
  const fields: string[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    const name = nameOf(bytes, el);
    if (seen.has(name)) throw malformed();
    seen.add(name);
    fields.push(name);
    switch (name) {
      case "_id":
        token = documentOf(bytes, el);
        break;
      case "operationType":
        operationType = stringOf(bytes, el);
        break;
      case "clusterTime":
        if (el.type !== BSON_TYPE.timestamp) throw malformed();
        // Low word: the increment. High word: the seconds.
        clusterTime = { t: uint32(bytes, el.valueStart + 4), i: uint32(bytes, el.valueStart) };
        break;
      case "ns":
        ns = namespaceOf(bytes, el);
        break;
      case "lsid":
        if (el.type !== BSON_TYPE.object) throw malformed();
        lsidKey = hexAt(bytes, el.valueStart, el.valueEnd);
        break;
      case "txnNumber":
        txnNumber = integerOf(bytes, el);
        break;
      case "documentKey":
        documentKey = documentOf(bytes, el);
        break;
      case "fullDocument":
        fullDocument = el.type === BSON_TYPE.null ? null : documentOf(bytes, el);
        break;
      case "updateDescription":
        updateDescription = documentOf(bytes, el);
        break;
      case "splitEvent":
        split = splitOf(bytes, el);
        break;
      default:
        // wallTime, collectionUUID, operationDescription and the rest are not
        // read by capture.
        break;
    }
  }
  if (token === null) throw malformed();
  // A transaction event carries both; any other event carries neither.
  if ((lsidKey === null) !== (txnNumber === null)) throw malformed();

  return {
    token,
    operationType,
    clusterTime,
    ns,
    lsidKey,
    txnNumber,
    documentKey,
    fullDocument,
    updateDescription,
    split,
    fields,
    size: bytes.length,
  };
}
