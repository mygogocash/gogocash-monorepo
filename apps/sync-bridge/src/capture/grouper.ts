// The capture grouper (#3020 S1 and S3; plan §6.1 and §7.1).
//
// It turns raw stream batches into closed groups, each applied later as one
// Postgres transaction:
//
// - Key. Events with an lsid group by (lsid, txnNumber). Events without one
//   group by identical clusterTime (probe 3: no insertMany event carries an
//   lsid, retryable or not). An expanded event without an lsid is a group of
//   its own.
// - Close. A group closes when the next event's key differs, or when a
//   batch's postBatchResumeToken differs from the last delivered `_id` (the
//   server has moved past it). Never at a bare getMore boundary (probe 1
//   showed transactions cut by getMore) and never while a split event is
//   incomplete.
// - Order. maxClusterTime is the max over a group's events; nothing assumes
//   they share one. A clusterTime below an earlier group's halts, and so does
//   a transaction key that reappears after its group closed.
// - T0 (plan §6.1, probe 2). A closed group is dropped only when its
//   maxClusterTime <= T0; a group straddling T0 is returned whole.
//
// It holds no I/O. A CaptureError leaves it refusing every later batch, so a
// caller cannot carry on from a half-applied batch.

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { ChangeEvent, FoldResult } from "../../../../packages/data-model/src/index.ts";
import { CaptureError, decodeEvent, type DecodedEvent } from "./decode.ts";
import { changeEventOf, foldGroup } from "./fold.ts";
import { SplitBuffer } from "./split.ts";
import type { StreamBatch } from "./stream.ts";

export { CaptureError } from "./decode.ts";
export type { CaptureErrorCode } from "./decode.ts";

/** A DDL or other non-CRUD event, carried for the applier's §7.1 policy. */
export interface ExpandedEvent {
  readonly operationType: string;
  /** "db.coll", "db", or null when the event names no namespace. */
  readonly ns: string | null;
}

export interface TxnGroup {
  readonly maxClusterTime: OplogTs;
  /** The raw `_id` of the group's last event (of its last fragment, when split). */
  readonly resumeToken: Uint8Array;
  readonly eventCount: number;
  readonly results: readonly FoldResult[];
  readonly expanded: readonly ExpandedEvent[];
}

export interface GrouperOptions {
  /** The archive's last oplog ts; null or absent applies every group. */
  readonly t0?: OplogTs | null;
  readonly maxGroupEvents?: number;
  readonly maxGroupBytes?: number;
  /**
   * How many sessions' closed transaction numbers are remembered for the
   * txn-reopened check; the least recently closed is forgotten first.
   */
  readonly maxTrackedSessions?: number;
}

const DEFAULT_MAX_GROUP_EVENTS = 100_000;
const DEFAULT_MAX_GROUP_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_TRACKED_SESSIONS = 100_000;

interface OpenGroup {
  readonly key: string;
  readonly lsidKey: string | null;
  readonly txnNumber: bigint | null;
  maxClusterTime: OplogTs;
  resumeToken: Uint8Array;
  eventCount: number;
  bytes: number;
  readonly changes: ChangeEvent[];
  readonly expanded: ExpandedEvent[];
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k += 1) if (a[k] !== b[k]) return false;
  return true;
}

export class Grouper {
  readonly #t0: OplogTs | null;
  readonly #maxEvents: number;
  readonly #maxBytes: number;
  readonly #maxSessions: number;
  readonly #split = new SplitBuffer();
  /** lsidKey to the highest closed txnNumber, oldest closed first. */
  readonly #closedTxns = new Map<string, bigint>();
  #open: OpenGroup | null = null;
  /** `_id` of the last raw event delivered, fragments included. */
  #lastId: Uint8Array | null = null;
  /** The highest clusterTime of any closed group. */
  #floor: OplogTs | null = null;
  #expandedSeq = 0;
  #skipped = 0;
  #failure: CaptureError | null = null;

  constructor(options: GrouperOptions = {}) {
    this.#t0 = options.t0 ?? null;
    this.#maxEvents = options.maxGroupEvents ?? DEFAULT_MAX_GROUP_EVENTS;
    this.#maxBytes = options.maxGroupBytes ?? DEFAULT_MAX_GROUP_BYTES;
    this.#maxSessions = options.maxTrackedSessions ?? DEFAULT_MAX_TRACKED_SESSIONS;
  }

  /** The groups this batch closed, in stream order. Throws CaptureError. */
  push(batch: StreamBatch): TxnGroup[] {
    if (this.#failure !== null) throw this.#failure;
    try {
      return this.#push(batch);
    } catch (error) {
      if (error instanceof CaptureError) this.#failure = error;
      throw error;
    }
  }

  /** True while a group, or a split event, is still open. */
  get open(): boolean {
    return this.#open !== null || this.#split.pending;
  }

  /** Closed groups dropped by the T0 rule. */
  get skippedGroups(): number {
    return this.#skipped;
  }

  #push(batch: StreamBatch): TxnGroup[] {
    const closed: TxnGroup[] = [];
    for (const raw of batch.events) {
      const decoded = decodeEvent(raw);
      this.#lastId = decoded.token;
      const event = this.#split.push(decoded);
      if (event === null) {
        if (this.#split.pendingBytes > this.#maxBytes) throw new CaptureError("group-too-large");
        continue;
      }
      this.#add(event, closed);
    }
    const pbrt = batch.postBatchResumeToken;
    if (this.#open !== null && !this.#split.pending && pbrt !== null && !bytesEqual(pbrt, this.#lastId!)) {
      this.#close(closed);
    }
    return closed;
  }

  #add(event: DecodedEvent, closed: TxnGroup[]): void {
    const { operationType, clusterTime } = event;
    if (operationType === null || clusterTime === null) throw new CaptureError("malformed-event");
    const change = changeEventOf(event, operationType);
    let key: string;
    if (event.lsidKey !== null) key = `txn:${event.lsidKey}:${event.txnNumber}`;
    else if (change === null) key = `expanded:${(this.#expandedSeq += 1)}`;
    else key = `ct:${clusterTime.t}:${clusterTime.i}`;

    if (this.#open !== null && this.#open.key !== key) this.#close(closed);
    if (this.#floor !== null && compareTs(clusterTime, this.#floor) < 0) {
      throw new CaptureError("cluster-time-regressed");
    }
    let group = this.#open;
    if (group === null) {
      if (event.lsidKey !== null) {
        const highest = this.#closedTxns.get(event.lsidKey);
        if (highest !== undefined && event.txnNumber! <= highest) throw new CaptureError("txn-reopened");
      }
      group = {
        key,
        lsidKey: event.lsidKey,
        txnNumber: event.txnNumber,
        maxClusterTime: clusterTime,
        resumeToken: event.token,
        eventCount: 0,
        bytes: 0,
        changes: [],
        expanded: [],
      };
      this.#open = group;
    }
    group.eventCount += 1;
    group.bytes += event.size;
    if (group.eventCount > this.#maxEvents || group.bytes > this.#maxBytes) {
      throw new CaptureError("group-too-large");
    }
    if (compareTs(clusterTime, group.maxClusterTime) > 0) group.maxClusterTime = clusterTime;
    group.resumeToken = event.token;
    if (change === null) group.expanded.push({ operationType, ns: event.ns });
    else group.changes.push(change);
  }

  #close(closed: TxnGroup[]): void {
    const group = this.#open!;
    this.#open = null;
    if (this.#floor === null || compareTs(group.maxClusterTime, this.#floor) > 0) {
      this.#floor = group.maxClusterTime;
    }
    if (group.lsidKey !== null) this.#rememberClosed(group.lsidKey, group.txnNumber!);
    if (this.#t0 !== null && compareTs(group.maxClusterTime, this.#t0) <= 0) {
      this.#skipped += 1;
      return;
    }
    closed.push({
      maxClusterTime: group.maxClusterTime,
      resumeToken: group.resumeToken,
      eventCount: group.eventCount,
      results: foldGroup(group.changes),
      expanded: group.expanded,
    });
  }

  #rememberClosed(lsidKey: string, txnNumber: bigint): void {
    // A group only opens above the session's highest closed txnNumber, so this
    // one is the new highest. Re-inserting moves the session to the most
    // recently closed end.
    this.#closedTxns.delete(lsidKey);
    this.#closedTxns.set(lsidKey, txnNumber);
    if (this.#closedTxns.size > this.#maxSessions) {
      this.#closedTxns.delete(this.#closedTxns.keys().next().value!);
    }
  }
}
