/**
 * The forward mirror's lag (plan §7.5; runbook section 8): when the dead-man
 * may be pinged, the rolling apply-lag histogram behind the `lag-high` page,
 * and the periodic lag line. Pure: no I/O and no clock of its own; the caller
 * passes every time in milliseconds on its clock.
 *
 * - Source lag. operationTime is the newest oplog time the server reported
 *   on a stream reply (the highest seen). The high-water mark is the highest
 *   clusterTime the bridge has fully consumed: a committed group's
 *   maxClusterTime, or, on an idle batch (it closed nothing and nothing is
 *   pending), the clusterTime of its postBatchResumeToken. The bridge is
 *   caught up while the high-water mark is within maxBehindSeconds of
 *   operationTime and the batch the check runs in arrived at most
 *   maxGroupWaitMs ago, so no closed group has waited longer than that to
 *   commit. Either side unknown is not caught up, and an operationTime no
 *   reply has carried for more than maxGroupWaitMs counts as unknown, so a
 *   stale one is never compared against a fresh high-water mark.
 * - The caught-up heartbeat (W1 S4a). The same two values, under far tighter
 *   limits of their own (CAUGHT_UP_LIMITS, never the dead-man's): the
 *   high-water mark within 1 cluster second of operationTime, on a batch
 *   and an operationTime each at most 1 s old on the caller's clock. Only
 *   then may the bridge attest on sync.checkpoint, stamped on the database
 *   clock, that it is caught up through the high-water mark (src/main.ts,
 *   src/state/store.ts markCaughtUp), which is what the admin API's
 *   freshness gate ages. Both cluster times are on Mongo's clock and both
 *   ages on the caller's, so no two clocks are compared.
 * - Apply lag. Each committed group adds commit time minus its maxClusterTime
 *   to a histogram of fixed buckets, kept per 10 s slot (windowMs / 30) for
 *   the last windowMs. A clusterTime counts whole seconds, so a sample can be
 *   up to 1 s high; a bridge clock ahead of Mongo's adds its skew. The p99 is
 *   nearest-rank, and a bucket bound sits exactly at p99LimitMs, so whether
 *   the p99 exceeds the limit is exact; the value is reported as its bucket.
 *
 * Everything it reports is counts and durations: never a document value, an
 * id or a resume token.
 */
import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";

export interface LagLimits {
  /** The dead-man is pinged only while the high-water mark is within this many seconds of operationTime (60). */
  readonly maxBehindSeconds: number;
  /** ... and while the batch the groups closed in, and the last reply that carried an operationTime, arrived at most this long ago (60 s). */
  readonly maxGroupWaitMs: number;
  /** `lag-high` pages when the apply-lag p99 over the window exceeds this (15 s). */
  readonly p99LimitMs: number;
  /** The rolling window (5 minutes), the least time between two `lag-high` pages, and the lag line's period. */
  readonly windowMs: number;
}

/** Plan §7.5: ping only within 60 s, page lag p99 > 15 s, over 5 minutes. */
export const PLAN_LAG_LIMITS: LagLimits = Object.freeze({
  maxBehindSeconds: 60,
  maxGroupWaitMs: 60_000,
  p99LimitMs: 15_000,
  windowMs: 300_000,
});

export interface CaughtUpLimits {
  /** The caught-up heartbeat attests only while the high-water mark is within this many cluster seconds of operationTime (1). */
  readonly maxBehindSeconds: number;
  /** ... and while the batch, and the last reply that carried an operationTime, arrived at most this long ago (1 s). */
  readonly maxEvidenceAgeMs: number;
  /** The least time between two tries of the heartbeat, on the bridge clock (1 s). */
  readonly minIntervalMs: number;
}

/**
 * The caught-up heartbeat's limits (W1 S4a; apps/admin-api README gaps 1 and
 * 10). With the admin gate's 5 s heartbeat age they bound the revocation
 * window to about 8 s: under 2 s for the whole-second cluster times, under
 * 1 s of evidence age and the write's own latency, on any database load.
 * Constants, never configuration: they are part of the gate's contract.
 */
export const CAUGHT_UP_LIMITS: CaughtUpLimits = Object.freeze({
  maxBehindSeconds: 1,
  maxEvidenceAgeMs: 1_000,
  minIntervalMs: 1_000,
});

/** The histogram's bucket bounds in ms; the limit is added to them. A sample over the last falls in an overflow bucket. */
const BOUNDS_MS = [100, 250, 500, 1_000, 2_000, 5_000, 10_000, 15_000, 30_000, 60_000, 300_000, 900_000, 3_600_000];
const SLOTS_PER_WINDOW = 30;

/** A percentile as its bucket: at most `atMostMs`, or over the largest bound when that is null. */
export interface Bucketed {
  readonly atMostMs: number | null;
}

export interface LagHigh {
  readonly p99: Bucketed;
  /** Groups committed in the window, and those over p99LimitMs. */
  readonly groups: number;
  readonly over: number;
}

export interface LagReport {
  readonly groups: number;
  /** Null when no group committed in the window. */
  readonly p50: Bucketed | null;
  readonly p99: Bucketed | null;
  /** How far the high-water mark is behind operationTime, or null when either is unknown. */
  readonly behindSeconds: number | null;
}

interface Slot {
  readonly index: number;
  readonly counts: number[];
}

function isLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export class LagMonitor {
  readonly limits: LagLimits;
  readonly #bounds: readonly number[];
  /** The bucket index of p99LimitMs: a p99 in a later bucket exceeds the limit. */
  readonly #limitBucket: number;
  readonly #slotMs: number;
  readonly #slots: Slot[] = [];
  #operationTime: OplogTs | null = null;
  /** When a reply last carried an operationTime, on the caller's clock. */
  #observedAt: number | null = null;
  #highWater: OplogTs | null = null;
  #pagedAt: number | null = null;
  #reportedAt: number;

  /** `startedAt` starts the lag line's period: the first line comes one window later. */
  constructor(startedAt: number, limits: Partial<LagLimits> = {}) {
    const merged = { ...PLAN_LAG_LIMITS, ...limits };
    for (const [name, value] of Object.entries(merged)) {
      if (!isLimit(value)) throw new RangeError(`lag limit ${name} must be a positive finite number`);
    }
    this.limits = Object.freeze(merged);
    this.#bounds = [...new Set([...BOUNDS_MS, merged.p99LimitMs])].sort((a, b) => a - b);
    this.#limitBucket = this.#bounds.indexOf(merged.p99LimitMs);
    this.#slotMs = merged.windowMs / SLOTS_PER_WINDOW;
    this.#reportedAt = startedAt;
  }

  /** Forgets the stream position (a new pass opens a new stream); the histogram and the page and line times stay. */
  restart(): void {
    this.#operationTime = null;
    this.#observedAt = null;
    this.#highWater = null;
  }

  /**
   * A reply's operationTime, from a batch that arrived at `at`. Any one
   * carried refreshes when one was last seen; the highest is kept. Null
   * (none, or not a timestamp) leaves both.
   */
  observe(operationTime: OplogTs | null, at: number): void {
    if (operationTime === null) return;
    this.#observedAt = at;
    if (this.#operationTime === null || compareTs(operationTime, this.#operationTime) > 0) this.#operationTime = operationTime;
  }

  /** Every event up to `clusterTime` is consumed: the postBatchResumeToken's, while nothing is pending. */
  consumedTo(clusterTime: OplogTs | null): void {
    if (clusterTime === null) return;
    if (this.#highWater === null || compareTs(clusterTime, this.#highWater) > 0) this.#highWater = clusterTime;
  }

  /** A group committed at `at`: it moves the high-water mark and adds its apply lag to the histogram. */
  committed(clusterTime: OplogTs | null, at: number): void {
    if (clusterTime === null) return;
    this.consumedTo(clusterTime);
    if (!Number.isFinite(at)) return;
    const lag = Math.max(0, at - clusterTime.t * 1000);
    let bucket = this.#bounds.findIndex((bound) => lag <= bound);
    if (bucket === -1) bucket = this.#bounds.length;
    this.#slotAt(at).counts[bucket]! += 1;
  }

  /** How far the high-water mark is behind operationTime, in whole seconds, or null when either is unknown. */
  behindSeconds(): number | null {
    if (this.#operationTime === null || this.#highWater === null) return null;
    return Math.max(0, this.#operationTime.t - this.#highWater.t);
  }

  /** Whether the dead-man may be pinged at `at`, for a batch that arrived at `batchAt`. */
  caughtUp(at: number, batchAt: number): boolean {
    const { maxBehindSeconds, maxGroupWaitMs } = this.limits;
    const behind = this.behindSeconds();
    if (behind === null || this.#observedAt === null || behind > maxBehindSeconds) return false;
    return at - batchAt <= maxGroupWaitMs && at - this.#observedAt <= maxGroupWaitMs;
  }

  /**
   * The high-water mark the caught-up heartbeat may attest at `at`, for a
   * batch that arrived at `batchAt`, or null: both sides known, the
   * high-water mark within CAUGHT_UP_LIMITS.maxBehindSeconds of
   * operationTime, and the batch and the last reply that carried an
   * operationTime at most maxEvidenceAgeMs old. A copy, so the caller can
   * never move the mark.
   */
  caughtUpThrough(at: number, batchAt: number): OplogTs | null {
    const { maxBehindSeconds, maxEvidenceAgeMs } = CAUGHT_UP_LIMITS;
    const behind = this.behindSeconds();
    const highWater = this.#highWater;
    if (behind === null || highWater === null || this.#observedAt === null || behind > maxBehindSeconds) return null;
    if (!(at - batchAt <= maxEvidenceAgeMs && at - this.#observedAt <= maxEvidenceAgeMs)) return null;
    return { t: highWater.t, i: highWater.i };
  }

  /**
   * A `lag-high` page due at `at`: the window's p99 exceeds the limit and no
   * page was due in the last window. Null otherwise.
   */
  lagHighDue(at: number): LagHigh | null {
    if (!Number.isFinite(at)) return null;
    const counts = this.#window(at);
    const groups = counts.reduce((sum, n) => sum + n, 0);
    if (groups === 0) return null;
    const p99 = this.#percentileBucket(counts, groups, 99);
    if (p99 <= this.#limitBucket) return null;
    if (this.#pagedAt !== null && !(at - this.#pagedAt >= this.limits.windowMs)) return null;
    this.#pagedAt = at;
    const over = counts.slice(this.#limitBucket + 1).reduce((sum, n) => sum + n, 0);
    return { p99: this.#bucketed(p99), groups, over };
  }

  /** The lag line due at `at`, once per window. Null otherwise. */
  reportDue(at: number): LagReport | null {
    if (!Number.isFinite(at) || !(at - this.#reportedAt >= this.limits.windowMs)) return null;
    this.#reportedAt = at;
    const counts = this.#window(at);
    const groups = counts.reduce((sum, n) => sum + n, 0);
    const percentile = (percent: number) => (groups === 0 ? null : this.#bucketed(this.#percentileBucket(counts, groups, percent)));
    return { groups, p50: percentile(50), p99: percentile(99), behindSeconds: this.behindSeconds() };
  }

  #slotAt(at: number): Slot {
    const index = Math.floor(at / this.#slotMs);
    const last = this.#slots.at(-1);
    // A clock that stepped back adds to the newest slot rather than reorder them.
    if (last !== undefined && index <= last.index) return last;
    this.#drop(at);
    const slot = { index, counts: new Array<number>(this.#bounds.length + 1).fill(0) };
    this.#slots.push(slot);
    return slot;
  }

  /** Drops the slots that end at or before at - windowMs, so the slots never outgrow one window. */
  #drop(at: number): void {
    const from = at - this.limits.windowMs;
    while (this.#slots.length > 0 && !((this.#slots[0]!.index + 1) * this.#slotMs > from)) this.#slots.shift();
  }

  /** The bucket counts of the slots that overlap (at - windowMs, at]; older slots are dropped. */
  #window(at: number): number[] {
    this.#drop(at);
    const counts = new Array<number>(this.#bounds.length + 1).fill(0);
    for (const slot of this.#slots) slot.counts.forEach((n, k) => (counts[k]! += n));
    return counts;
  }

  /** The bucket of the nearest-rank `percent` percentile of `groups` samples; integer arithmetic, so the rank is exact. */
  #percentileBucket(counts: readonly number[], groups: number, percent: number): number {
    const rank = Math.ceil((groups * percent) / 100);
    let seen = 0;
    for (let k = 0; k < counts.length; k += 1) {
      seen += counts[k]!;
      if (seen >= rank) return k;
    }
    return counts.length - 1;
  }

  #bucketed(bucket: number): Bucketed {
    return { atMostMs: bucket < this.#bounds.length ? this.#bounds[bucket]! : null };
  }

  /** The largest bucket bound: a percentile over it is reported as over this. */
  get largestBoundMs(): number {
    return this.#bounds.at(-1)!;
  }
}

/** A duration in ms as the lines print it: 250 ms, 15 s, 2.5 s, 5 min, 1 h. */
export function formatDuration(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms >= 1_000) return `${ms / 1_000} s`;
  return `${ms} ms`;
}

function bucketText(monitor: LagMonitor, value: Bucketed): string {
  return value.atMostMs === null ? `over ${formatDuration(monitor.largestBoundMs)}` : `at most ${formatDuration(value.atMostMs)}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The note a `lag-high` page's stderr line carries: durations and counts only. */
export function lagHighNote(monitor: LagMonitor, page: LagHigh): string {
  const { windowMs, p99LimitMs } = monitor.limits;
  return (
    `the apply-lag p99 over the last ${formatDuration(windowMs)} is above ${formatDuration(p99LimitMs)} (${bucketText(monitor, page.p99)}): ` +
    `${page.over} of ${plural(page.groups, "group")} took longer from clusterTime to commit`
  );
}

/** The periodic lag line: durations and counts only. */
export function lagReportLine(monitor: LagMonitor, report: LagReport): string {
  const window = `${plural(report.groups, "group")} committed in the last ${formatDuration(monitor.limits.windowMs)}`;
  const apply =
    report.p50 === null || report.p99 === null
      ? ""
      : `, apply lag p50 ${bucketText(monitor, report.p50)} and p99 ${bucketText(monitor, report.p99)}`;
  const source =
    report.behindSeconds === null
      ? "how far the stream is behind operationTime is not known yet"
      : `the stream is ${report.behindSeconds} s behind operationTime`;
  return `lag: ${window}${apply}; ${source}`;
}
