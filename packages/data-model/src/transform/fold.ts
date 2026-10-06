// The per-document fold of one transaction group (#3025, plan section 5;
// exported for the bridge, #3020).
//
// A group's events are applied as one PG transaction holding the final state
// of each document it touched: the last post-image, or a delete. Documents are
// keyed by namespace and by the documentKey's raw bytes, so an ObjectId _id
// and a string _id with the same hex are different documents. Results keep the
// order in which each document first appears. When the last event of a
// document has no post-image, the result says so; it is never reconstructed.

import { hexAt } from "./bson-bytes.ts";

export type ChangeOp = "insert" | "update" | "replace" | "delete";

export interface ChangeEvent {
  readonly op: ChangeOp;
  readonly ns: string;
  /** The raw documentKey document. */
  readonly documentKey: Uint8Array;
  /** The raw post-image; null for a delete, or when the stream had none. */
  readonly postImage: Uint8Array | null;
}

export type FoldResult =
  | {
      readonly kind: "upsert";
      readonly ns: string;
      readonly documentKey: Uint8Array;
      readonly postImage: Uint8Array;
    }
  | {
      readonly kind: "delete";
      readonly ns: string;
      readonly documentKey: Uint8Array;
    }
  | {
      readonly kind: "image-missing";
      readonly ns: string;
      readonly documentKey: Uint8Array;
    };

function resultOf(event: ChangeEvent): FoldResult {
  const { ns, documentKey, postImage } = event;
  switch (event.op) {
    case "delete":
      return { kind: "delete", ns, documentKey };
    case "insert":
    case "update":
    case "replace":
      return postImage === null
        ? { kind: "image-missing", ns, documentKey }
        : { kind: "upsert", ns, documentKey, postImage };
    default:
      throw new TypeError("foldTransaction: unknown change operation");
  }
}

/** One result per (ns, documentKey bytes), in first-seen order; the last event wins. */
export function foldTransaction(events: Iterable<ChangeEvent>): FoldResult[] {
  const results: FoldResult[] = [];
  const slots = new Map<string, Map<string, number>>();
  for (const event of events) {
    const result = resultOf(event);
    let keys = slots.get(event.ns);
    if (keys === undefined) {
      keys = new Map();
      slots.set(event.ns, keys);
    }
    const key = hexAt(event.documentKey, 0, event.documentKey.length);
    const slot = keys.get(key);
    if (slot === undefined) {
      keys.set(key, results.length);
      results.push(result);
    } else {
      results[slot] = result;
    }
  }
  return results;
}
