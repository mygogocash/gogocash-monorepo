// Oplog entries, read by element type and name only: no value is decoded, so
// an entry holding invalid UTF-8 or a near-16 MiB payload costs nothing here.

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
  /** One entry of a transaction that spans several oplog entries. */
  readonly partialTxn: boolean;
}

const encoder = new TextEncoder();
const TS = encoder.encode("ts");
const O = encoder.encode("o");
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

/** `ts`, `applyOps` and `partialTxn` of one raw oplog entry. */
export function oplogMarkers(bytes: Uint8Array, offset = 0): OplogMarkers {
  const elements = walkDocument(bytes);
  let ts: OplogTs | null = null;
  let applyOps = false;
  let partialTxn = false;
  for (const el of elements) {
    if (el.type === BSON_TYPE.timestamp && nameIs(bytes, el, TS)) {
      // Low word: the increment. High word: the seconds.
      ts = {
        t: uint32(bytes, el.valueStart + 4),
        i: uint32(bytes, el.valueStart),
      };
    } else if (nameIs(bytes, el, PARTIAL_TXN)) {
      partialTxn = true;
    } else if (el.type === BSON_TYPE.object && nameIs(bytes, el, O)) {
      applyOps = walkDocument(bytes, el.valueStart, 1).some((inner) =>
        nameIs(bytes, inner, APPLY_OPS),
      );
    }
  }
  if (ts === null) throw new ArchiveError("oplog-entry-without-ts", offset);
  return { ts, applyOps, partialTxn };
}

/** Negative, zero or positive, as `a` sorts before, with or after `b`. */
export function compareTs(a: OplogTs, b: OplogTs): number {
  return a.t === b.t ? a.i - b.i : a.t - b.t;
}
