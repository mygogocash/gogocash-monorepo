import assert from "node:assert/strict";
import { test } from "node:test";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { CAUGHT_UP_LIMITS, formatDuration, lagHighNote, lagReportLine, LagMonitor, PLAN_LAG_LIMITS } from "../src/ops/lag.ts";

// Pure: every time is a number the test picks, on a clock aligned to the
// monitor's 10 s slots.
const T0 = Date.parse("2026-10-03T00:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60_000;

/** A Mongo timestamp at `ms` on the test's clock. */
const tsAt = (ms: number): OplogTs => ({ t: Math.floor(ms / 1000), i: 1 });

/** A monitor whose stream is at `operationTime` and whose high-water mark is `behind` seconds before it. */
function positioned(behind: number): LagMonitor {
  const lag = new LagMonitor(T0);
  lag.observe(tsAt(T0), T0);
  lag.consumedTo(tsAt(T0 - behind * SECOND));
  return lag;
}

/** Commits `count` groups at `at`, each `lagMs` after its clusterTime. */
function commit(lag: LagMonitor, at: number, lagMs: number, count = 1): void {
  for (let n = 0; n < count; n += 1) lag.committed(tsAt(at - lagMs), at);
}

test("the plan's limits: ping within 60 s, a group waits at most 60 s, page a p99 over 15 s, over 5 minutes", () => {
  assert.deepEqual({ ...PLAN_LAG_LIMITS }, { maxBehindSeconds: 60, maxGroupWaitMs: 60_000, p99LimitMs: 15_000, windowMs: 300_000 });
  assert.ok(Object.isFrozen(PLAN_LAG_LIMITS));
  assert.deepEqual({ ...new LagMonitor(T0).limits }, { ...PLAN_LAG_LIMITS });
});

test("caught up only while the high-water mark is within 60 s of operationTime", () => {
  assert.equal(positioned(0).caughtUp(T0, T0), true);
  assert.equal(positioned(60).caughtUp(T0, T0), true, "60 s behind is within the limit");
  assert.equal(positioned(61).caughtUp(T0, T0), false);
  assert.equal(positioned(600).caughtUp(T0, T0), false);
  assert.equal(positioned(61).behindSeconds(), 61);
  // A high-water mark past operationTime (an older reply's) is not behind.
  const ahead = new LagMonitor(T0);
  ahead.observe(tsAt(T0), T0);
  ahead.consumedTo(tsAt(T0 + 5 * SECOND));
  assert.equal(ahead.behindSeconds(), 0);
});

test("either side unknown is not caught up", () => {
  const none = new LagMonitor(T0);
  assert.equal(none.behindSeconds(), null);
  assert.equal(none.caughtUp(T0, T0), false);
  const noHighWater = new LagMonitor(T0);
  noHighWater.observe(tsAt(T0), T0);
  noHighWater.consumedTo(null);
  noHighWater.committed(null, T0);
  assert.equal(noHighWater.caughtUp(T0, T0), false);
  const noOperationTime = new LagMonitor(T0);
  noOperationTime.observe(null, T0);
  noOperationTime.consumedTo(tsAt(T0));
  assert.equal(noOperationTime.caughtUp(T0, T0), false);
});

test("a closed group that waited more than 60 s since its batch arrived is not caught up", () => {
  const lag = positioned(0);
  assert.equal(lag.caughtUp(T0 + 60 * SECOND, T0), true);
  assert.equal(lag.caughtUp(T0 + 60 * SECOND + 1, T0), false);
  assert.equal(lag.caughtUp(Number.NaN, T0), false, "a clock that is not a number is not caught up");
});

test("operationTime and the high-water mark keep the highest seen, and restart() forgets both", () => {
  const lag = new LagMonitor(T0);
  lag.observe({ t: 100, i: 2 }, T0);
  lag.observe({ t: 90, i: 1 }, T0);
  lag.observe(null, T0);
  lag.consumedTo({ t: 50, i: 5 });
  lag.committed({ t: 40, i: 1 }, T0);
  lag.consumedTo(null);
  assert.equal(lag.behindSeconds(), 50, "a lower operationTime or clusterTime after a higher one is ignored");
  lag.restart();
  assert.equal(lag.behindSeconds(), null);
  assert.equal(lag.caughtUp(T0, T0), false);
});

test("an operationTime no reply has carried for more than 60 s is unknown, so not caught up", () => {
  const lag = new LagMonitor(T0);
  lag.observe(tsAt(T0), T0);
  // Later replies carry none, while the token keeps the high-water mark up with the clock.
  lag.observe(null, T0 + 60 * SECOND);
  lag.consumedTo(tsAt(T0 + 60 * SECOND));
  assert.equal(lag.caughtUp(T0 + 60 * SECOND, T0 + 60 * SECOND), true, "60 s after the last one is within the limit");
  lag.observe(null, T0 + 61 * SECOND);
  lag.consumedTo(tsAt(T0 + 61 * SECOND));
  assert.equal(lag.caughtUp(T0 + 61 * SECOND, T0 + 61 * SECOND), false);
  // A reply that carries one again, even a lower one than the highest seen, is fresh.
  lag.observe(tsAt(T0 - SECOND), T0 + 62 * SECOND);
  assert.equal(lag.caughtUp(T0 + 62 * SECOND, T0 + 62 * SECOND), true);
});

test("lag-high is due when the window's p99 apply lag exceeds 15 s, and never at exactly 15 s", () => {
  const exact = new LagMonitor(T0);
  commit(exact, T0, 15 * SECOND, 3);
  assert.equal(exact.lagHighDue(T0), null);

  const over = new LagMonitor(T0);
  commit(over, T0, 15 * SECOND + 1);
  assert.deepEqual(over.lagHighDue(T0), { p99: { atMostMs: 30_000 }, groups: 1, over: 1 });

  assert.equal(new LagMonitor(T0).lagHighDue(T0), null, "no group, no page");
});

test("the p99 is nearest-rank: 1 slow group in 100 does not page, 2 do", () => {
  const one = new LagMonitor(T0);
  commit(one, T0, 500, 99);
  commit(one, T0, 20 * SECOND);
  assert.equal(one.lagHighDue(T0), null);

  const two = new LagMonitor(T0);
  commit(two, T0, 500, 98);
  commit(two, T0, 20 * SECOND, 2);
  assert.deepEqual(two.lagHighDue(T0), { p99: { atMostMs: 30_000 }, groups: 100, over: 2 });
});

test("lag-high is due at most once per window, and the window slides by 10 s slots", () => {
  const lag = new LagMonitor(T0);
  commit(lag, T0, 20 * SECOND);
  assert.notEqual(lag.lagHighDue(T0), null);
  commit(lag, T0 + MINUTE, 20 * SECOND);
  assert.equal(lag.lagHighDue(T0 + MINUTE), null, "paged within the window");
  // A slot counts while it overlaps the last 5 minutes: T0's [T0, T0 + 10 s) still does at T0 + 5 min.
  assert.equal(lag.reportDue(T0 + 5 * MINUTE)?.groups, 2);
  // 5 min 10 s after the page: T0's slot has left the window, T0 + 1 min's has not.
  commit(lag, T0 + 5 * MINUTE + 10 * SECOND, 20 * SECOND);
  assert.deepEqual(lag.lagHighDue(T0 + 5 * MINUTE + 10 * SECOND), { p99: { atMostMs: 30_000 }, groups: 2, over: 2 });
  // Fast groups only after the slow ones left the window: nothing due.
  commit(lag, T0 + 12 * MINUTE, 100);
  assert.equal(lag.lagHighDue(T0 + 12 * MINUTE), null);
});

test("a clock that steps back adds to the newest slot, and one that is not a number neither records nor pages", () => {
  const lag = new LagMonitor(T0);
  commit(lag, T0 + MINUTE, 20 * SECOND);
  commit(lag, T0, 20 * SECOND);
  lag.committed(tsAt(T0), Number.NaN);
  assert.equal(lag.lagHighDue(Number.NaN), null);
  assert.deepEqual(lag.lagHighDue(T0 + MINUTE), { p99: { atMostMs: 30_000 }, groups: 2, over: 2 });
  assert.equal(lag.reportDue(Number.NaN), null);
});

test("a lag over the largest bucket reports as over it, and a clock behind the clusterTime counts as no lag", () => {
  const lag = new LagMonitor(T0);
  commit(lag, T0, 2 * 3_600_000);
  lag.committed(tsAt(T0 + 10 * SECOND), T0);
  const page = lag.lagHighDue(T0);
  assert.deepEqual(page, { p99: { atMostMs: null }, groups: 2, over: 1 });
  assert.equal(
    lagHighNote(lag, page!),
    "the apply-lag p99 over the last 5 min is above 15 s (over 1 h): 1 of 2 groups took longer from clusterTime to commit",
  );
});

test("the lag line is due once per window, the first one window after the start, with counts and durations only", () => {
  const lag = positioned(3);
  assert.equal(lag.reportDue(T0 + 5 * MINUTE - 1), null);
  const empty = lag.reportDue(T0 + 5 * MINUTE);
  assert.deepEqual(empty, { groups: 0, p50: null, p99: null, behindSeconds: 3 });
  assert.equal(
    lagReportLine(lag, empty!),
    "lag: 0 groups committed in the last 5 min; the stream is 3 s behind operationTime",
  );
  // A clusterTime counts whole seconds: 200 ms after T0 + 6 min - 1 s reads as 1.2 s.
  commit(lag, T0 + 6 * MINUTE, 0, 2);
  commit(lag, T0 + 6 * MINUTE + 200, 1_200);
  commit(lag, T0 + 6 * MINUTE, 4 * SECOND);
  lag.observe(tsAt(T0 + 6 * MINUTE + 3 * SECOND), T0 + 6 * MINUTE);
  assert.equal(lag.reportDue(T0 + 6 * MINUTE), null, "one line per window");
  const report = lag.reportDue(T0 + 10 * MINUTE);
  assert.deepEqual(report, { groups: 4, p50: { atMostMs: 100 }, p99: { atMostMs: 5_000 }, behindSeconds: 3 });
  assert.equal(
    lagReportLine(lag, report!),
    "lag: 4 groups committed in the last 5 min, apply lag p50 at most 100 ms and p99 at most 5 s; the stream is 3 s behind operationTime",
  );
  lag.restart();
  const unknown = lag.reportDue(T0 + 15 * MINUTE);
  assert.equal(
    lagReportLine(lag, unknown!),
    "lag: 0 groups committed in the last 5 min; how far the stream is behind operationTime is not known yet",
  );
});

test("restart() keeps the histogram and the last page: a re-taken lock does not page twice in one window", () => {
  const lag = new LagMonitor(T0);
  commit(lag, T0, 20 * SECOND);
  assert.notEqual(lag.lagHighDue(T0), null);
  lag.restart();
  commit(lag, T0 + SECOND, 20 * SECOND);
  assert.equal(lag.lagHighDue(T0 + SECOND), null);
  assert.equal(lag.reportDue(T0 + 5 * MINUTE)?.groups, 2);
});

test("other limits: a p99 limit between the fixed buckets is a bucket bound of its own, so the comparison stays exact", () => {
  const lag = new LagMonitor(T0, { p99LimitMs: 7_000, windowMs: 60_000, maxBehindSeconds: 5, maxGroupWaitMs: 1_000 });
  commit(lag, T0, 7_000);
  assert.equal(lag.lagHighDue(T0), null);
  commit(lag, T0, 7_001);
  assert.deepEqual(lag.lagHighDue(T0), { p99: { atMostMs: 10_000 }, groups: 2, over: 1 });
  assert.equal(
    lagHighNote(lag, { p99: { atMostMs: 10_000 }, groups: 2, over: 1 }),
    "the apply-lag p99 over the last 1 min is above 7 s (at most 10 s): 1 of 2 groups took longer from clusterTime to commit",
  );
  lag.observe(tsAt(T0), T0);
  lag.consumedTo(tsAt(T0 - 6 * SECOND));
  assert.equal(lag.caughtUp(T0, T0), false);
});

test("a limit that is not a positive finite number is refused", () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "60" as unknown as number]) {
    assert.throws(() => new LagMonitor(T0, { maxBehindSeconds: bad }), RangeError);
  }
  assert.throws(() => new LagMonitor(T0, { windowMs: 0 }), /lag limit windowMs must be a positive finite number/);
});

test("durations print in their largest whole unit", () => {
  assert.deepEqual(
    [250, 1_000, 2_500, 15_000, 60_000, 90_000, 300_000, 3_600_000].map(formatDuration),
    ["250 ms", "1 s", "2.5 s", "15 s", "1 min", "90 s", "5 min", "1 h"],
  );
});

// ------------------------------------------------------------ the caught-up heartbeat (W1 S4a)

test("the caught-up heartbeat's limits: within 1 cluster second, on evidence at most 1 s old, at most one try a second", () => {
  assert.deepEqual({ ...CAUGHT_UP_LIMITS }, { maxBehindSeconds: 1, maxEvidenceAgeMs: 1_000, minIntervalMs: 1_000 });
  assert.ok(Object.isFrozen(CAUGHT_UP_LIMITS));
});

test("caughtUpThrough is the high-water mark only while it is within 1 cluster second of operationTime", () => {
  assert.deepEqual(positioned(0).caughtUpThrough(T0, T0), tsAt(T0));
  assert.deepEqual(positioned(1).caughtUpThrough(T0, T0), tsAt(T0 - SECOND), "1 s behind is within the limit");
  assert.equal(positioned(2).caughtUpThrough(T0, T0), null);
  // The dead-man's gate is far wider: 60 s behind still pings, and attests nothing.
  assert.equal(positioned(60).caughtUp(T0, T0), true);
  assert.equal(positioned(60).caughtUpThrough(T0, T0), null);
  // A high-water mark past operationTime (an older reply's) is not behind: it is attested as it is.
  const ahead = new LagMonitor(T0);
  ahead.observe(tsAt(T0), T0);
  ahead.consumedTo(tsAt(T0 + 5 * SECOND));
  assert.deepEqual(ahead.caughtUpThrough(T0, T0), tsAt(T0 + 5 * SECOND));
});

test("caughtUpThrough is null while either side is unknown, and after restart()", () => {
  assert.equal(new LagMonitor(T0).caughtUpThrough(T0, T0), null);
  const noHighWater = new LagMonitor(T0);
  noHighWater.observe(tsAt(T0), T0);
  noHighWater.consumedTo(null);
  noHighWater.committed(null, T0);
  assert.equal(noHighWater.caughtUpThrough(T0, T0), null);
  const noOperationTime = new LagMonitor(T0);
  noOperationTime.observe(null, T0);
  noOperationTime.consumedTo(tsAt(T0));
  assert.equal(noOperationTime.caughtUpThrough(T0, T0), null);
  const restarted = positioned(0);
  restarted.restart();
  assert.equal(restarted.caughtUpThrough(T0, T0), null, "a new stream attests only from its own replies");
});

test("caughtUpThrough is null on evidence more than 1 s old: the batch, or the last reply that carried an operationTime", () => {
  const lag = positioned(0);
  assert.deepEqual(lag.caughtUpThrough(T0 + SECOND, T0), tsAt(T0), "a batch 1 s old is within the limit");
  assert.equal(lag.caughtUpThrough(T0 + SECOND + 1, T0), null, "a batch more than 1 s old is not");
  assert.equal(lag.caughtUp(T0 + SECOND + 1, T0), true, "while the dead-man's 60 s still hold");
  assert.equal(lag.caughtUpThrough(Number.NaN, T0), null, "a clock that is not a number attests nothing");
  // The batch's own age counts even when a later reply carried a fresh operationTime.
  const later = positioned(0);
  later.observe(tsAt(T0), T0 + SECOND + 1);
  assert.equal(later.caughtUpThrough(T0 + SECOND + 1, T0), null, "a batch more than 1 s old, a fresh reply");
  assert.deepEqual(later.caughtUpThrough(T0 + SECOND + 1, T0 + 1), tsAt(T0), "a batch 1 s old, a fresh reply");

  // Later replies carry no operationTime, while the token keeps up with the clock.
  const quiet = new LagMonitor(T0);
  quiet.observe(tsAt(T0), T0);
  quiet.observe(null, T0 + SECOND);
  quiet.consumedTo(tsAt(T0 + SECOND));
  assert.deepEqual(quiet.caughtUpThrough(T0 + SECOND, T0 + SECOND), tsAt(T0 + SECOND), "1 s after the last one is within the limit");
  quiet.observe(null, T0 + SECOND + 1);
  assert.equal(quiet.caughtUpThrough(T0 + SECOND + 1, T0 + SECOND + 1), null);
  // A reply that carries one again, even a lower one than the highest seen, is fresh evidence.
  quiet.observe(tsAt(T0 - SECOND), T0 + 2 * SECOND);
  assert.deepEqual(quiet.caughtUpThrough(T0 + 2 * SECOND, T0 + 2 * SECOND), tsAt(T0 + SECOND));
});

test("caughtUpThrough keeps its own limits whatever the dead-man's are, and hands back a copy", () => {
  const wide = new LagMonitor(T0, { maxBehindSeconds: 600, maxGroupWaitMs: 600_000 });
  wide.observe(tsAt(T0), T0);
  wide.consumedTo(tsAt(T0 - 2 * SECOND));
  assert.equal(wide.caughtUp(T0, T0), true);
  assert.equal(wide.caughtUpThrough(T0, T0), null);
  assert.equal(wide.caughtUpThrough(T0 + SECOND + 1, T0 + SECOND + 1), null);

  const lag = positioned(0);
  const through = lag.caughtUpThrough(T0, T0) as { t: number; i: number };
  through.t = 0;
  assert.deepEqual(lag.caughtUpThrough(T0, T0), tsAt(T0), "changing the answer never moves the high-water mark");
});
