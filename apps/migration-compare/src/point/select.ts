// K1 (#3017): choose the point in time the nightly compare reads Postgres at.
// Pure: no clock, no I/O, and bigint microseconds throughout (never a Date).
//
// Amendment A1 (approved-program.md A1.3 'LSN restore' and the 'Nightly
// compare redesign' paragraph of A1.4): PlanetScale Postgres 17 has no
// branch-at-LSN, so the compare restores to a point in time after the last
// bridge group at or before T0 and before the next group, at least 5 minutes
// old. committed_at is a group transaction's START time (now() in the
// bridge's insert), not its commit time. The bridge applies one group per
// transaction, in order, on one session, so group k commits before group k+1
// begins: commit_k <= start_k+1 < commit_k+1. The target is therefore the
// next group's committed_at itself. A restore to that moment holds every
// group up to the one at T0 and none after it. A target any earlier can fall
// before commit_k when groups run back to back (a gap under the margin), and
// a later one can include group k+1.
//
// This assumes the restore includes a transaction that committed at or
// before the target time and excludes one that committed after it (spike S4
// confirms PlanetScale's semantics and granularity; both are UNVERIFIED). A
// restore that lands on the wrong side of a group is caught after the
// restore: assertRestoredSeq (provider.ts) refuses unless the restored
// max(seq) equals expectedSeq.
//
// Accepted deviation from the #3017 brief, which fixed a beforeMarginUs
// policy field (1_000n) and a target of beforeUs - beforeMarginUs: there is
// no margin, for the reason above. S4 must confirm that a restore to time T
// includes a transaction committed exactly at T (README, Compare-point rules).

import type { OplogTs } from "../../../../packages/data-model/src/archive/index.ts";
import { oplogTsKey, type CheckpointHistoryRow } from "./history.ts";

export interface ComparePointPolicy {
  /** The youngest a target may be. */
  readonly minAgeUs: bigint;
  /** The oldest a target may be. */
  readonly maxAgeUs: bigint;
}

export const DEFAULT_POINT_POLICY: ComparePointPolicy = Object.freeze({
  // PlanetScale cannot restore to the last 5 minutes (A1.3 'History and PITR').
  minAgeUs: 300_000_000n,
  // The default PITR window is 2 days (A1.3 'History and PITR').
  maxAgeUs: 172_800_000_000n,
});

export interface ComparePoint {
  /** T0 as oplogTsKey encodes it. */
  readonly t0Key: bigint;
  /** The seq of the last group at or before T0: the restored max(seq). */
  readonly expectedSeq: bigint;
  readonly nextSeq: bigint;
  /** The WAL position before the next group's first write. */
  readonly nextLsnBefore: string;
  /** The start of the window: the expected group's committed_at. */
  readonly notBeforeUs: bigint;
  /** The end of the window: the next group's committed_at, excluded. */
  readonly beforeUs: bigint;
  /** The point in time to restore to: beforeUs, the next group's start. */
  readonly targetUs: bigint;
}

export type PointSelection =
  | { readonly kind: "point"; readonly point: ComparePoint }
  | {
      readonly kind: "wait";
      readonly reason: "BRIDGE_BEHIND" | "TOO_RECENT";
      readonly retryAfterMs: number | null;
    }
  | {
      readonly kind: "refuse";
      readonly reason: "NO_T0" | "HISTORY_NOT_MONOTONIC" | "BEFORE_HISTORY" | "WINDOW_EMPTY" | "OUT_OF_RETENTION";
    };

function isMonotonic(history: readonly CheckpointHistoryRow[]): boolean {
  for (let n = 1; n < history.length; n += 1) {
    const previous = history[n - 1]!;
    const current = history[n]!;
    if (current.seq <= previous.seq) return false;
    if (current.groupMaxClusterTime < previous.groupMaxClusterTime) return false;
  }
  return true;
}

/**
 * The compare point for T0, or why there is none yet (wait) or none at all
 * (refuse). `history` is ascending by seq, as readHistoryWindow returns it.
 *
 * Rules, first match wins:
 *   1. no T0: refuse NO_T0;
 *   2. seq not strictly increasing, or a clusterTime decreasing: refuse
 *      HISTORY_NOT_MONOTONIC;
 *   3. no row at or before T0: refuse BEFORE_HISTORY;
 *   4. no row after it: wait BRIDGE_BEHIND, with no retry hint;
 *   5. the window is [atOrBefore.committedAt, next.committedAt) and the
 *      target is the window's end, the next group's start;
 *   6. a target at or before the window's start: refuse WINDOW_EMPTY;
 *   7. a target older than maxAgeUs: refuse OUT_OF_RETENTION;
 *   8. a target younger than minAgeUs: wait TOO_RECENT, with the delay in
 *      milliseconds rounded up.
 */
export function selectComparePoint(
  history: readonly CheckpointHistoryRow[],
  t0: OplogTs | null,
  nowUs: bigint,
  policy: ComparePointPolicy = DEFAULT_POINT_POLICY,
): PointSelection {
  if (t0 === null) return { kind: "refuse", reason: "NO_T0" };
  if (!isMonotonic(history)) return { kind: "refuse", reason: "HISTORY_NOT_MONOTONIC" };

  const t0Key = oplogTsKey(t0);
  let at = -1;
  for (let n = 0; n < history.length; n += 1) {
    if (history[n]!.groupMaxClusterTime <= t0Key) at = n;
  }
  if (at === -1) return { kind: "refuse", reason: "BEFORE_HISTORY" };

  const atOrBefore = history[at]!;
  const next = history[at + 1];
  if (next === undefined) return { kind: "wait", reason: "BRIDGE_BEHIND", retryAfterMs: null };

  const point: ComparePoint = {
    t0Key,
    expectedSeq: atOrBefore.seq,
    nextSeq: next.seq,
    nextLsnBefore: next.lsnBefore,
    notBeforeUs: atOrBefore.committedAtUs,
    beforeUs: next.committedAtUs,
    targetUs: next.committedAtUs,
  };

  if (point.targetUs <= point.notBeforeUs) return { kind: "refuse", reason: "WINDOW_EMPTY" };
  const ageUs = nowUs - point.targetUs;
  if (ageUs > policy.maxAgeUs) return { kind: "refuse", reason: "OUT_OF_RETENTION" };
  if (ageUs < policy.minAgeUs) {
    const waitUs = point.targetUs + policy.minAgeUs - nowUs;
    return { kind: "wait", reason: "TOO_RECENT", retryAfterMs: Number((waitUs + 999n) / 1000n) };
  }
  return { kind: "point", point };
}
