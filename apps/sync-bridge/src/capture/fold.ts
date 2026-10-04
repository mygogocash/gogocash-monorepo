// The per-document fold of one capture group (#3020 S1 and S4, plan §7.1).
//
// A group's CRUD events become ChangeEvents and go through foldTransaction
// from @gogocash/data-model (#3166), which keys on (ns, documentKey bytes) and
// lets the last event win. The bridge never re-implements that fold. Expanded
// (DDL) events are not folded; the grouper carries them beside the results.
//
// S4: a document whose last event has no post-image (an update under
// fullDocument 'whenAvailable' on a collection without images) gets the
// chain the applier rebuilds it from: the last post-image the group saw for
// it, if any, and the raw updateDescription of every image-less update after
// that, in stream order. The chain only names bytes; the rebuild itself is
// src/apply/delta-rebuild.ts.

import {
  foldTransaction,
  type ChangeEvent,
  type ChangeOp,
  type FoldResult,
} from "../../../../packages/data-model/src/index.ts";
import { hexAt } from "../../../../packages/data-model/src/transform/bson-bytes.ts";
import { CaptureError, type DecodedEvent } from "./decode.ts";

/** A ChangeEvent with the event's raw updateDescription (null when it had none). */
export interface BridgeChange extends ChangeEvent {
  readonly updateDescription: Uint8Array | null;
}

/**
 * How to rebuild a missing post-image: `base` is the last post-image of the
 * document earlier in the group, or null to start from the raw.docs row;
 * `deltas` are the raw updateDescriptions to apply to it, in stream order.
 */
export interface ImageRebuild {
  readonly base: Uint8Array | null;
  readonly deltas: readonly Uint8Array[];
}

/**
 * A fold result. An image-missing result carries its rebuild chain; null
 * means the chain is broken (a delete, an insert or replace without an image,
 * or an update without an updateDescription) and the image cannot be rebuilt.
 */
export type BridgeFoldResult =
  | Extract<FoldResult, { kind: "upsert" | "delete" }>
  | {
      readonly kind: "image-missing";
      readonly ns: string;
      readonly documentKey: Uint8Array;
      readonly rebuild?: ImageRebuild | null;
    };

const CRUD: ReadonlySet<string> = new Set<ChangeOp>(["insert", "update", "replace", "delete"]);

/**
 * The BridgeChange of a CRUD event, or null for an expanded event. An event
 * with a documentKey is CRUD-shaped, so an unknown type that carries one is
 * refused rather than passed on as DDL. Throws CaptureError.
 */
export function changeEventOf(event: DecodedEvent, operationType: string): BridgeChange | null {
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
    updateDescription: event.updateDescription,
  };
}

/** A chain while it is built; null once broken. */
type Chain = { base: Uint8Array | null; deltas: Uint8Array[] } | null;

/** One step of a document's chain, in stream order. */
function extend(chain: Chain | undefined, change: BridgeChange): Chain {
  if (change.op === "delete") return null;
  if (change.postImage !== null) return { base: change.postImage, deltas: [] };
  if (change.op !== "update" || change.updateDescription === null || chain === null) return null;
  // undefined: the document's first event in the group, so the base is raw.docs.
  const next = chain ?? { base: null, deltas: [] };
  next.deltas.push(change.updateDescription);
  return next;
}

const keyOf = (ns: string, documentKey: Uint8Array): string =>
  `${ns}\u0000${hexAt(documentKey, 0, documentKey.length)}`;

/**
 * The group's final state per document: the last post-image, a delete, or
 * image-missing with its rebuild chain. foldTransaction decides the results;
 * one stream-order pass per (ns, documentKey bytes) attaches the chains.
 */
export function foldGroup(changes: readonly BridgeChange[]): BridgeFoldResult[] {
  const results: BridgeFoldResult[] = foldTransaction(changes);
  if (!results.some((result) => result.kind === "image-missing")) return results;
  const chains = new Map<string, Chain>();
  for (const change of changes) {
    const key = keyOf(change.ns, change.documentKey);
    chains.set(key, extend(chains.get(key), change));
  }
  return results.map((result) => {
    if (result.kind !== "image-missing") return result;
    const chain = chains.get(keyOf(result.ns, result.documentKey)) ?? null;
    return { ...result, rebuild: chain === null ? null : { base: chain.base, deltas: chain.deltas } };
  });
}
