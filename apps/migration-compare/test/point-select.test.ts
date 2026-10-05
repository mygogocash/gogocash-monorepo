import assert from "node:assert/strict";
import { test } from "node:test";

import { oplogTsKey, type CheckpointHistoryRow } from "../src/point/history.ts";
import {
  DEFAULT_POINT_POLICY,
  selectComparePoint,
  type ComparePoint,
  type ComparePointPolicy,
  type PointSelection,
} from "../src/point/select.ts";

// 2026-10-03T00:00:00Z in microseconds; the tests never build a Date.
const BASE_US = 1_790_985_600_000_000n;
const SECOND_US = 1_000_000n;
const HOUR_US = 3_600n * SECOND_US;

function key(t: number, i: number): bigint {
  return (BigInt(t) << 32n) | BigInt(i);
}

function row(seq: bigint, t: number, i: number, committedAtUs: bigint): CheckpointHistoryRow {
  return {
    seq,
    groupMaxClusterTime: key(t, i),
    lsnBefore: `0/${(Number(seq) * 0x1000).toString(16).toUpperCase()}`,
    committedAtUs,
  };
}

/** Five groups committed ten seconds apart, clusterTimes (100,1) .. (102,0). */
const HISTORY: readonly CheckpointHistoryRow[] = [
  row(1n, 100, 1, BASE_US),
  row(2n, 100, 5, BASE_US + 10n * SECOND_US),
  row(3n, 101, 0, BASE_US + 20n * SECOND_US),
  row(4n, 101, 9, BASE_US + 30n * SECOND_US),
  row(5n, 102, 0, BASE_US + 40n * SECOND_US),
];

/** An hour after the last group: old enough, well inside the PITR window. */
const NOW_US = BASE_US + HOUR_US;

function pointOf(selection: PointSelection): ComparePoint {
  assert.equal(selection.kind, "point", `expected a point, got ${JSON.stringify(selection, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))}`);
  return (selection as { point: ComparePoint }).point;
}

test("DEFAULT_POINT_POLICY: 5 min minimum age and the 2-day PITR window", () => {
  assert.deepEqual(DEFAULT_POINT_POLICY, {
    minAgeUs: 300_000_000n,
    maxAgeUs: 172_800_000_000n,
  });
});

test("T0 equal to a group's clusterTime selects that group and the NEXT row's lsn_before", () => {
  const t0 = { t: 100, i: 5 };
  const point = pointOf(selectComparePoint(HISTORY, t0, NOW_US));
  assert.deepEqual(point, {
    t0Key: key(100, 5),
    expectedSeq: 2n,
    nextSeq: 3n,
    nextLsnBefore: HISTORY[2]!.lsnBefore,
    notBeforeUs: HISTORY[1]!.committedAtUs,
    beforeUs: HISTORY[2]!.committedAtUs,
    targetUs: HISTORY[2]!.committedAtUs,
  });
  // The naive choice, the first row whose clusterTime is >= T0, is row 2
  // itself; its lsn_before is the state BEFORE the group at T0 was applied.
  const naive = HISTORY.find((r) => r.groupMaxClusterTime >= oplogTsKey(t0))!;
  assert.notEqual(point.nextLsnBefore, naive.lsnBefore);
  assert.notEqual(point.expectedSeq, naive.seq - 1n);
});

test("T0 strictly between two groups selects the earlier one", () => {
  const point = pointOf(selectComparePoint(HISTORY, { t: 100, i: 7 }, NOW_US));
  assert.equal(point.expectedSeq, 2n);
  assert.equal(point.nextSeq, 3n);
  assert.equal(point.nextLsnBefore, HISTORY[2]!.lsnBefore);

  const later = pointOf(selectComparePoint(HISTORY, { t: 101, i: 100 }, NOW_US));
  assert.equal(later.expectedSeq, 4n);
  assert.equal(later.nextSeq, 5n);
});

test("T0 before the first group, or an empty history, refuses BEFORE_HISTORY", () => {
  assert.deepEqual(selectComparePoint(HISTORY, { t: 100, i: 0 }, NOW_US), {
    kind: "refuse",
    reason: "BEFORE_HISTORY",
  });
  assert.deepEqual(selectComparePoint(HISTORY, { t: 99, i: 4_000_000 }, NOW_US), {
    kind: "refuse",
    reason: "BEFORE_HISTORY",
  });
  assert.deepEqual(selectComparePoint([], { t: 100, i: 5 }, NOW_US), {
    kind: "refuse",
    reason: "BEFORE_HISTORY",
  });
});

test("no group after T0 waits BRIDGE_BEHIND with no retry hint", () => {
  for (const t0 of [
    { t: 102, i: 0 },
    { t: 500, i: 0 },
  ]) {
    assert.deepEqual(selectComparePoint(HISTORY, t0, NOW_US), {
      kind: "wait",
      reason: "BRIDGE_BEHIND",
      retryAfterMs: null,
    });
  }
});

test("a missing T0 refuses NO_T0", () => {
  assert.deepEqual(selectComparePoint(HISTORY, null, NOW_US), { kind: "refuse", reason: "NO_T0" });
});

test("a history that is not ordered refuses HISTORY_NOT_MONOTONIC", () => {
  const swapped = [HISTORY[0]!, HISTORY[2]!, HISTORY[1]!, HISTORY[3]!];
  const duplicateSeq = [HISTORY[0]!, { ...HISTORY[1]!, seq: 1n }, HISTORY[2]!];
  const clusterTimeBack = [HISTORY[0]!, HISTORY[1]!, { ...HISTORY[2]!, groupMaxClusterTime: key(100, 4) }, HISTORY[3]!];
  for (const history of [swapped, duplicateSeq, clusterTimeBack]) {
    assert.deepEqual(selectComparePoint(history, { t: 100, i: 5 }, NOW_US), {
      kind: "refuse",
      reason: "HISTORY_NOT_MONOTONIC",
    });
  }
  // Equal clusterTimes do not decrease; the later group is the one at T0.
  const equal = [HISTORY[0]!, HISTORY[1]!, { ...HISTORY[2]!, groupMaxClusterTime: key(100, 5) }, HISTORY[3]!];
  assert.equal(pointOf(selectComparePoint(equal, { t: 100, i: 5 }, NOW_US)).expectedSeq, 3n);
});

test("targetUs is exactly beforeUs, and an empty window refuses WINDOW_EMPTY", () => {
  const point = pointOf(selectComparePoint(HISTORY, { t: 101, i: 0 }, NOW_US));
  assert.equal(point.beforeUs, BASE_US + 30n * SECOND_US);
  assert.equal(point.targetUs, BASE_US + 30n * SECOND_US);
  assert.equal(point.notBeforeUs, BASE_US + 20n * SECOND_US);

  // A next group that started at or before the expected one's start (a
  // clock step back) leaves no moment between the two.
  const tight = (gapUs: bigint) => [row(1n, 100, 1, BASE_US), row(2n, 100, 2, BASE_US + gapUs)];
  for (const gapUs of [-1n, 0n]) {
    assert.deepEqual(selectComparePoint(tight(gapUs), { t: 100, i: 1 }, NOW_US), {
      kind: "refuse",
      reason: "WINDOW_EMPTY",
    });
  }
  const justEnough = pointOf(selectComparePoint(tight(1n), { t: 100, i: 1 }, NOW_US));
  assert.equal(justEnough.targetUs, BASE_US + 1n);
  assert.equal(justEnough.notBeforeUs, BASE_US);
});

test("a target younger than 5 minutes waits TOO_RECENT with the exact retry delay", () => {
  const targetUs = HISTORY[2]!.committedAtUs;
  const at = (nowUs: bigint) => selectComparePoint(HISTORY, { t: 100, i: 5 }, nowUs);

  assert.deepEqual(at(targetUs + 60n * SECOND_US), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 240_000 });
  // A fraction of a millisecond rounds up, so a retry is never early.
  assert.deepEqual(at(targetUs + 60n * SECOND_US + 1n), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 240_000 });
  assert.deepEqual(at(targetUs + 60n * SECOND_US - 1n), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 240_001 });
  assert.deepEqual(at(targetUs + 300n * SECOND_US - 1n), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 1 });
  // A target before now (the clock is behind the bridge) waits the full age.
  assert.deepEqual(at(targetUs - 2_000n), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 300_002 });
  // Exactly 5 minutes old is old enough.
  assert.equal(at(targetUs + 300n * SECOND_US).kind, "point");
});

test("a target older than the PITR window refuses OUT_OF_RETENTION", () => {
  const targetUs = HISTORY[2]!.committedAtUs;
  const at = (nowUs: bigint) => selectComparePoint(HISTORY, { t: 100, i: 5 }, nowUs);
  assert.equal(at(targetUs + 172_800_000_000n).kind, "point");
  assert.deepEqual(at(targetUs + 172_800_000_001n), { kind: "refuse", reason: "OUT_OF_RETENTION" });
});

test("oplogTsKey is (t << 32) | i, exact at the uint32 limits, and refuses anything else", () => {
  assert.equal(oplogTsKey({ t: 0, i: 0 }), 0n);
  assert.equal(oplogTsKey({ t: 1, i: 2 }), 4_294_967_298n);
  assert.equal(oplogTsKey({ t: 2 ** 32 - 1, i: 2 ** 32 - 1 }), 0xffff_ffff_ffff_ffffn);
  assert.equal(oplogTsKey({ t: 1_791_244_800, i: 7 }), (1_791_244_800n << 32n) | 7n);
  for (const ts of [
    { t: -1, i: 0 },
    { t: 0, i: -1 },
    { t: 1.5, i: 0 },
    { t: 0, i: 0.5 },
    { t: 2 ** 32, i: 0 },
    { t: 0, i: 2 ** 32 },
    { t: Number.NaN, i: 0 },
    { t: Number.POSITIVE_INFINITY, i: 0 },
  ]) {
    assert.throws(() => oplogTsKey(ts), RangeError, JSON.stringify(ts));
  }
});

test("the rules apply in their documented precedence", () => {
  const unordered = [HISTORY[1]!, HISTORY[0]!];
  // 1 before 2: no T0 wins over a broken history.
  assert.deepEqual(selectComparePoint(unordered, null, NOW_US), { kind: "refuse", reason: "NO_T0" });
  // 2 before 3: a broken history wins over a T0 before it.
  assert.deepEqual(selectComparePoint(unordered, { t: 1, i: 0 }, NOW_US), {
    kind: "refuse",
    reason: "HISTORY_NOT_MONOTONIC",
  });
  // 3 before 4: T0 before a single row is BEFORE_HISTORY, not BRIDGE_BEHIND.
  assert.deepEqual(selectComparePoint([HISTORY[0]!], { t: 1, i: 0 }, NOW_US), {
    kind: "refuse",
    reason: "BEFORE_HISTORY",
  });
  // 4 before 6-8: a bridge that is behind waits even when "now" is absurd.
  assert.deepEqual(selectComparePoint([HISTORY[0]!], { t: 100, i: 1 }, 0n), {
    kind: "wait",
    reason: "BRIDGE_BEHIND",
    retryAfterMs: null,
  });
  // 6 before 8: an empty window refuses even when it is also too recent.
  const tight = [row(1n, 100, 1, BASE_US), row(2n, 100, 2, BASE_US)];
  assert.deepEqual(selectComparePoint(tight, { t: 100, i: 1 }, BASE_US), { kind: "refuse", reason: "WINDOW_EMPTY" });
  // 6 before 7: an empty window refuses even when it is also out of retention.
  assert.deepEqual(selectComparePoint(tight, { t: 100, i: 1 }, BASE_US + 1_000n * HOUR_US), {
    kind: "refuse",
    reason: "WINDOW_EMPTY",
  });
  // 7 before 8, under a policy where both can hold at once.
  const inverted: ComparePointPolicy = { minAgeUs: 10n * SECOND_US, maxAgeUs: 5n * SECOND_US };
  const targetUs = HISTORY[2]!.committedAtUs;
  assert.deepEqual(selectComparePoint(HISTORY, { t: 100, i: 5 }, targetUs + 7n * SECOND_US, inverted), {
    kind: "refuse",
    reason: "OUT_OF_RETENTION",
  });
});

test("a custom age policy moves the age bounds and never the target", () => {
  const policy: ComparePointPolicy = { minAgeUs: 1n * SECOND_US, maxAgeUs: 2n * HOUR_US };
  const point = pointOf(selectComparePoint(HISTORY, { t: 100, i: 5 }, NOW_US, policy));
  assert.equal(point.targetUs, HISTORY[2]!.committedAtUs);
  assert.equal(point.beforeUs, HISTORY[2]!.committedAtUs);
  assert.deepEqual(selectComparePoint(HISTORY, { t: 100, i: 5 }, point.targetUs + 500_000n, policy), {
    kind: "wait",
    reason: "TOO_RECENT",
    retryAfterMs: 500,
  });
});

test("a serial bridge's back-to-back groups: the target is the next group's start, so group k is restored", () => {
  // Group 1 starts at BASE and commits 700 us later; group 2 starts 100 us
  // after that. committed_at is each transaction's START, so for a serial
  // bridge commit_1 <= start_2 < commit_2: a restore to start_2 holds group 1
  // and not group 2. A target before start_2 can fall before commit_1.
  const backToBack = [row(1n, 100, 1, BASE_US), row(2n, 100, 2, BASE_US + 800n)];
  const point = pointOf(selectComparePoint(backToBack, { t: 100, i: 1 }, NOW_US));
  assert.equal(point.expectedSeq, 1n);
  assert.equal(point.targetUs, BASE_US + 800n);
  assert.equal(point.targetUs, point.beforeUs);
});
