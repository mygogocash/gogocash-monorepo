// The per-document fold of one capture group (#3020 S1, plan §7.1).
//
// A group's CRUD events become ChangeEvents and go through foldTransaction
// from @gogocash/data-model (#3166), which keys on (ns, documentKey bytes) and
// lets the last event win. The bridge never re-implements that fold. Expanded
// (DDL) events are not folded; the grouper carries them beside the results.

import {
  foldTransaction,
  type ChangeEvent,
  type ChangeOp,
  type FoldResult,
} from "../../../../packages/data-model/src/index.ts";
import { CaptureError, type DecodedEvent } from "./decode.ts";

const CRUD: ReadonlySet<string> = new Set<ChangeOp>(["insert", "update", "replace", "delete"]);

/**
 * The ChangeEvent of a CRUD event, or null for an expanded event. An event
 * with a documentKey is CRUD-shaped, so an unknown type that carries one is
 * refused rather than passed on as DDL. Throws CaptureError.
 */
export function changeEventOf(event: DecodedEvent, operationType: string): ChangeEvent | null {
  if (!CRUD.has(operationType)) {
    if (event.documentKey !== null) throw new CaptureError("unknown-operation");
    return null;
  }
  const op = operationType as ChangeOp;
  // Database names cannot contain ".", so a CRUD namespace without one has no collection.
  if (event.ns === null || !event.ns.includes(".") || event.documentKey === null) {
    throw new CaptureError("malformed-event");
  }
  return {
    op,
    ns: event.ns,
    documentKey: event.documentKey,
    postImage: op === "delete" ? null : event.fullDocument,
  };
}

/** The group's final state per document: the last post-image, a delete, or image-missing. */
export function foldGroup(changes: readonly ChangeEvent[]): FoldResult[] {
  return foldTransaction(changes);
}
