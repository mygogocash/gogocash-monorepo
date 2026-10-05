// K15 (#3017): the reader of the S4 point-in-time restore spike. Given the
// writer's markers and the target T a branch was restored to, it computes
// the seq the restore should hold, reads the restored max(seq) and reports
// the verdict, whether the commit nearest T is included and how far T was
// from it.
//
// The expected seq comes from the compare's own selectComparePoint. Each
// marker is a history row whose committed_at is its start and whose cluster
// time is its commit clock, and T is passed as T0 (an oplogTsKey is any
// int8, so a microsecond time is one). The rule "the last group at or before
// T0" then names the last marker whose commit clock is at or before T, and
// the point's target is the next marker's start: the moment the compare
// itself would restore to for that group.
//
// A commit lies in [commit_clock, acked]. A target inside that interval
// cannot tell whether the commit was before it, so either side is UNCERTAIN;
// outside it, the restore must hold exactly the expected seq (MATCH) or it
// does not (MISMATCH). The age rules are not applied: the console refuses a
// target younger than 5 minutes, and retention is the console's.

import type { OplogTs } from "../../../../packages/data-model/src/archive/index.ts";
import type { CheckpointHistoryRow } from "../../src/point/history.ts";
import { selectComparePoint, type ComparePointPolicy } from "../../src/point/select.ts";
import type { SqlQueryable } from "../../src/sql/session.ts";
import { isoOfMicros, SpikeError, type Marker } from "./markers.ts";

export const READER_SCHEMA = "spike-pitr-reader/v1";

export type RestoreVerdict = "MATCH" | "MISMATCH" | "UNCERTAIN";

export interface RestoredRow {
  readonly seq: bigint;
  readonly startUs: bigint;
}

/** Value-free: seq numbers, times and signed microsecond differences. */
export interface RestoreReport {
  readonly schema: typeof READER_SCHEMA;
  readonly target: string;
  readonly target_us: string;
  readonly restored_seq: string | null;
  readonly expected_seq: string | null;
  readonly verdict: RestoreVerdict;
  /** Whether the restore holds the marker whose commit clock is nearest the target. */
  readonly included_at_target: boolean | null;
  readonly nearest_commit_seq: string | null;
  /** The target minus that marker's commit clock: negative when the target is before it. */
  readonly gap_to_nearest_commit_us: string | null;
  /** That marker's acked minus its commit clock: how long its commit could have taken. */
  readonly nearest_commit_window_us: string | null;
  /** The compare's own target for the expected group: the next marker's start. */
  readonly compare_target: string | null;
  readonly compare_target_us: string | null;
  readonly target_minus_compare_target_us: string | null;
}

const NO_AGE_RULE: ComparePointPolicy = Object.freeze({ minAgeUs: 0n, maxAgeUs: 1n << 62n });
const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;

/**
 * Epoch microseconds of a strict ISO 8601 UTC time with up to six
 * fractional digits, or null for anything else (including a date that does
 * not exist).
 */
export function parseTarget(text: string): bigint | null {
  const match = ISO_UTC.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(ms);
  const exists =
    year >= 1970 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  if (!exists) return null;
  return BigInt(ms) * 1000n + BigInt((match[7] ?? "").padEnd(6, "0"));
}

/** The microseconds as the T0 whose oplogTsKey equals them. */
function asT0(us: bigint): OplogTs {
  return { t: Number(us >> 32n), i: Number(us & 0xffff_ffffn) };
}

/** The highest restored marker and its start, or null for an empty table. */
export async function readRestored(session: SqlQueryable): Promise<RestoredRow | null> {
  const { rows } = await session.query<{ seq: unknown; start_us: unknown }>(
    `SELECT seq, (extract(epoch FROM committed_at) * 1000000)::bigint AS start_us
       FROM spike_pitr.markers ORDER BY seq DESC LIMIT 1`,
  );
  const row = rows[0];
  if (row === undefined) return null;
  if (typeof row.seq !== "bigint" || typeof row.start_us !== "bigint") throw new TypeError("a marker column is not an int8 bigint");
  return { seq: row.seq, startUs: row.start_us };
}

const decimal = (value: bigint | null | undefined) => (value === null || value === undefined ? null : String(value));
const abs = (value: bigint) => (value < 0n ? -value : value);

/**
 * The verdict on a restore to `targetUs` that holds `restored`. Throws
 * markers-file-mismatch when the restored row is not one of `markers`
 * (another run or another database), and unexpected-selection when the
 * markers are not in commit order.
 */
export function judgeRestore(
  markers: readonly Marker[],
  targetUs: bigint,
  restored: RestoredRow | null,
): RestoreReport {
  if (restored !== null) {
    const same = markers.find((m) => m.seq === restored.seq);
    if (same === undefined || same.startUs !== restored.startUs) throw new SpikeError("markers-file-mismatch");
  }
  const last = markers.at(-1);
  if (last === undefined) throw new SpikeError("markers-invalid");

  const history: CheckpointHistoryRow[] = markers.map((m) => ({
    seq: m.seq,
    groupMaxClusterTime: m.commitClockUs,
    lsnBefore: m.lsnBefore,
    committedAtUs: m.startUs,
  }));
  // After every time the markers hold, so no target is too recent.
  const nowUs = (last.ackedUs > targetUs ? last.ackedUs : targetUs) + 1n;
  const selection = selectComparePoint(history, asT0(targetUs), nowUs, NO_AGE_RULE);

  let expectedAt: number;
  let compareTargetUs: bigint | null = null;
  if (selection.kind === "point") {
    expectedAt = markers.findIndex((m) => m.seq === selection.point.expectedSeq);
    compareTargetUs = selection.point.targetUs;
  } else if (selection.kind === "wait" && selection.reason === "BRIDGE_BEHIND") {
    expectedAt = markers.length - 1;
  } else if (selection.kind === "refuse" && selection.reason === "BEFORE_HISTORY") {
    expectedAt = -1;
  } else {
    throw new SpikeError("unexpected-selection");
  }
  const expected = markers[expectedAt] ?? null;
  const previous = markers[expectedAt - 1] ?? null;
  const following = markers[expectedAt + 1] ?? null;

  const restoredSeq = restored?.seq ?? null;
  const uncertain = expected !== null && targetUs < expected.ackedUs;
  const consistent: readonly (bigint | null)[] = uncertain ? [previous?.seq ?? null, expected.seq] : [expected?.seq ?? null];
  const verdict: RestoreVerdict = !consistent.includes(restoredSeq) ? "MISMATCH" : uncertain ? "UNCERTAIN" : "MATCH";

  // The commit at or before the target wins a tie.
  let nearest: Marker | null = expected;
  if (
    following !== null &&
    (nearest === null || abs(following.commitClockUs - targetUs) < abs(targetUs - nearest.commitClockUs))
  ) {
    nearest = following;
  }

  return {
    schema: READER_SCHEMA,
    target: isoOfMicros(targetUs),
    target_us: String(targetUs),
    restored_seq: decimal(restoredSeq),
    expected_seq: decimal(expected?.seq),
    verdict,
    included_at_target: nearest === null ? null : restoredSeq !== null && restoredSeq >= nearest.seq,
    nearest_commit_seq: decimal(nearest?.seq),
    gap_to_nearest_commit_us: nearest === null ? null : String(targetUs - nearest.commitClockUs),
    nearest_commit_window_us: nearest === null ? null : String(nearest.ackedUs - nearest.commitClockUs),
    compare_target: compareTargetUs === null ? null : isoOfMicros(compareTargetUs),
    compare_target_us: decimal(compareTargetUs),
    target_minus_compare_target_us: compareTargetUs === null ? null : String(targetUs - compareTargetUs),
  };
}
