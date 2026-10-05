// Reassembly of `$changeStreamSplitLargeEvent` fragments (#3020 S1, plan §7.1).
//
// The rules are those of scripts/migration/capture-probes/analyze.mjs
// `reassembleSplit`, which probe 4 proved on 8.0.28: every fragment carries
// `splitEvent`, all agree on `of`, they arrive as fragments 1..of in order,
// and their top-level fields (other than `_id` and `splitEvent`) are
// disjoint. Only fragment 1 carries ns, operationType, documentKey and
// clusterTime; the post-image can arrive in a later fragment, so nothing may
// route or fold an event before it is whole. The reassembled event's token is
// the LAST fragment's `_id`: resuming after it resumes after the whole event.

import { CaptureError, type DecodedEvent, type SplitMarker } from "./decode.ts";

/** Field names every fragment carries; they are not part of the event body. */
const PER_FRAGMENT = new Set(["_id", "splitEvent"]);

function markersOf(fragments: readonly DecodedEvent[]): SplitMarker[] {
  const markers: SplitMarker[] = [];
  for (const fragment of fragments) {
    if (fragment.split === null) throw new CaptureError("split-not-a-fragment");
    markers.push(fragment.split);
  }
  return markers;
}

/**
 * Checks fragments received so far. With `complete`, they must be the whole
 * set 1..of; otherwise they must be its first `fragments.length` members.
 */
function checkOrder(fragments: readonly DecodedEvent[], complete: boolean): void {
  if (fragments.length === 0) throw new CaptureError("split-missing-fragment");
  const markers = markersOf(fragments);
  const of = markers[0]!.of;
  if (markers.some((marker) => marker.of !== of)) throw new CaptureError("split-of-mismatch");
  for (let k = 1; k < markers.length; k += 1) {
    if (markers[k]!.fragment <= markers[k - 1]!.fragment) throw new CaptureError("split-out-of-order");
  }
  const prefix = markers.every((marker, k) => marker.fragment === k + 1);
  if (!prefix || markers.length > of || (complete && markers.length !== of)) {
    throw new CaptureError("split-missing-fragment");
  }
}

/** The field of the one fragment that delivered `name`, or null. */
function pick<T>(fragments: readonly DecodedEvent[], name: string, read: (event: DecodedEvent) => T | null): T | null {
  const owner = fragments.find((fragment) => fragment.fields.includes(name));
  return owner === undefined ? null : read(owner);
}

/** One event from all of its fragments, in arrival order. Throws CaptureError. */
export function reassembleSplit(fragments: readonly DecodedEvent[]): DecodedEvent {
  checkOrder(fragments, true);
  const fields: string[] = [];
  for (const fragment of fragments) {
    for (const name of fragment.fields) {
      if (PER_FRAGMENT.has(name)) continue;
      if (fields.includes(name)) throw new CaptureError("split-duplicate-field");
      fields.push(name);
    }
  }
  return {
    token: fragments.at(-1)!.token,
    operationType: pick(fragments, "operationType", (event) => event.operationType),
    clusterTime: pick(fragments, "clusterTime", (event) => event.clusterTime),
    ns: pick(fragments, "ns", (event) => event.ns),
    lsidKey: pick(fragments, "lsid", (event) => event.lsidKey),
    txnNumber: pick(fragments, "txnNumber", (event) => event.txnNumber),
    documentKey: pick(fragments, "documentKey", (event) => event.documentKey),
    fullDocument: pick(fragments, "fullDocument", (event) => event.fullDocument),
    updateDescription: pick(fragments, "updateDescription", (event) => event.updateDescription),
    split: null,
    fields: ["_id", ...fields],
    size: fragments.reduce((sum, fragment) => sum + fragment.size, 0),
  };
}

/**
 * Holds the fragments of at most one split event as they arrive. A plain
 * event passes straight through; a fragment is held until its set is
 * complete, then the reassembled event is returned. Order is checked as each
 * fragment arrives, so a gap fails at the fragment after it, not at the end.
 */
export class SplitBuffer {
  #fragments: DecodedEvent[] = [];
  #bytes = 0;

  /** The event, the reassembled event, or null while a split is incomplete. */
  push(event: DecodedEvent): DecodedEvent | null {
    if (this.#fragments.length === 0 && event.split === null) return event;
    // A plain event inside a split means the split never completed.
    if (event.split === null) throw new CaptureError("split-missing-fragment");
    this.#fragments.push(event);
    this.#bytes += event.size;
    checkOrder(this.#fragments, false);
    if (this.#fragments.length < event.split.of) return null;
    const fragments = this.#fragments;
    this.#fragments = [];
    this.#bytes = 0;
    return reassembleSplit(fragments);
  }

  /** True while a split event is incomplete. */
  get pending(): boolean {
    return this.#fragments.length > 0;
  }

  /** Bytes held for the incomplete split event. */
  get pendingBytes(): number {
    return this.#bytes;
  }
}
