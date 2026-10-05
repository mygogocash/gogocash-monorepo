// Oplog entries, read by element type and name: no document value is
// decoded, so an entry holding invalid UTF-8 or a near-16 MiB payload costs
// nothing here. Two server-written values are read as raw bytes: the
// Timestamp `ts`, and the `op` code, compared with "c" byte for byte.
//
// The markers follow mongod's OplogEntry rules. An entry is an applyOps batch
// when it is a command (op "c") whose `o` holds `applyOps`. It is one chunk of
// a multi-entry transaction (OplogEntry::isPartialTransaction) when that `o`
// also holds `partialTxn`. mongod 8.0.28 writes `partialTxn: true` inside `o`
// and nowhere else (probed; see docs/migration/archive-reader.md), so a
// top-level element or a user document's field of that name is never a
// marker. Presence is the test, as in apps/migration-compare's window index.

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";
import { ArchiveError } from "./format.ts";

/** A BSON Timestamp: seconds and the increment within that second. */
export interface OplogTs {
  readonly t: number;
  readonly i: number;
}

export interface OplogMarkers {
  readonly ts: OplogTs;
  /** A command entry whose `o` holds `applyOps` (a transaction's batch). */
  readonly applyOps: boolean;
  /**
   * One chunk of a transaction that spans several oplog entries: an applyOps
   * command whose `o` also holds partialTxn. The committing entry is not one.
   */
  readonly partialTxn: boolean;
}

const encoder = new TextEncoder();
const TS = encoder.encode("ts");
const O = encoder.encode("o");
const OP = encoder.encode("op");
const APPLY_OPS = encoder.encode("applyOps");
const PARTIAL_TXN = encoder.encode("partialTxn");

function nameIs(bytes: Uint8Array, el: BsonElement, name: Uint8Array): boolean {
  if (el.nameEnd - el.nameStart !== name.length) return false;
  for (let k = 0; k < name.length; k += 1) {
    if (bytes[el.nameStart + k] !== name[k]) return false;
  }
  return true;
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

/** True when `el` is a string element whose value is exactly "c". */
function isCommandCode(bytes: Uint8Array, el: BsonElement): boolean {
  // A string value is an int32 length (bytes plus NUL), the bytes, the NUL.
  return (
    el.type === BSON_TYPE.string &&
    el.valueEnd - el.valueStart === 6 &&
    uint32(bytes, el.valueStart) === 2 &&
    bytes[el.valueStart + 4] === 0x63
  );
}

/** `ts`, `applyOps` and `partialTxn` of one raw oplog entry. */
export function oplogMarkers(bytes: Uint8Array, offset = 0): OplogMarkers {
  const elements = walkDocument(bytes);
  let ts: OplogTs | null = null;
  let command = false;
  let o: BsonElement | null = null;
  for (const el of elements) {
    if (el.type === BSON_TYPE.timestamp && nameIs(bytes, el, TS)) {
      // Low word: the increment. High word: the seconds.
      ts = {
        t: uint32(bytes, el.valueStart + 4),
        i: uint32(bytes, el.valueStart),
      };
    } else if (nameIs(bytes, el, OP)) {
      command = isCommandCode(bytes, el);
    } else if (el.type === BSON_TYPE.object && nameIs(bytes, el, O)) {
      o = el;
    }
  }
  if (ts === null) throw new ArchiveError("oplog-entry-without-ts", offset);
  let applyOps = false;
  let partialTxn = false;
  if (command && o !== null) {
    // Only the direct children of `o`: a nested op's user document may hold
    // fields with either name.
    const inner = walkDocument(bytes, o.valueStart, 1);
    applyOps = inner.some((el) => nameIs(bytes, el, APPLY_OPS));
    partialTxn = applyOps && inner.some((el) => nameIs(bytes, el, PARTIAL_TXN));
  }
  return { ts, applyOps, partialTxn };
}

/** Negative, zero or positive, as `a` sorts before, with or after `b`. */
export function compareTs(a: OplogTs, b: OplogTs): number {
  return a.t === b.t ? a.i - b.i : a.t - b.t;
}
