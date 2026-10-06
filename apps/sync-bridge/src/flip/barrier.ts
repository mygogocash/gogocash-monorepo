// The lag-0 barrier wait (#3016, #3014; plan §8 step 2, §8.1 flip step 1 and
// §9.4 T+15). Lag 0 means a sync_barrier document written by ops_barrier has
// been applied: every write committed before it is then in Postgres. ops-run's
// sync-barrier step (apps/ops-run/src/steps/sync-barrier.ts) inserts that
// document and prints its _id and the insert's operationTime; this module
// waits, with a bound, until the forward store shows it applied.
//
// - Applied means, read in one statement and so one snapshot: the barrier's
//   raw.docs row, keyed by the BSON of `{_id: <id>}` (sync_barrier has no
//   code contract, so the bridge writes it to raw.docs only), at or past the
//   barrier's clusterTime, and the last committed group's clusterTime
//   (sync.checkpoint_history) at or past it too. The applier writes both in
//   the group's transaction; a row written outside the stream is not enough.
// - The database is a parameter. Which database holds sync_barrier is a
//   founder fact (#3177 question 4), so the caller names it, as ops-run
//   names it in OPS_RUN_MONGO_URI.
// - Bounded. A stopped or lagging bridge ends the wait at `timeoutMs` (at
//   most an hour; the flip window is 30 minutes) with barrier-timeout. The
//   bound covers each read too: a read must answer within what is left of
//   it, or the wait ends with barrier-timeout, so a read that hangs (a
//   partition, a lock queued behind DDL) cannot hold it past the bound. That
//   read is not cancelled; its late answer is dropped. A HALTED or
//   RESEED_REQUIRED store ends the wait at once, even when the barrier was
//   applied before the halt, because the flip must not go on over a halted
//   bridge.
// - Read-only and value-free. One SELECT per poll and nothing else; every
//   error is a BarrierError whose message is its code, or the SqlError of a
//   failed read, which carries a SQLSTATE only. The id is never printed.
//
// `sync-bridge wait-barrier` (./wait-command.ts) runs this as a command; the
// flip planner (./flip.ts) waits as its first step. The id is never printed.

import { BSON } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { SqlQueryable } from "../sql/client.ts";
import { int64ToTs, tsToInt64 } from "../state/store.ts";

/** The plan's barrier collection, in the database the caller names. */
export const BARRIER_COLLECTION = "sync_barrier";

/** The longest wait accepted: twice the 30-minute flip window (W7). */
export const MAX_BARRIER_WAIT_MS = 60 * 60_000;

const DEFAULT_INTERVAL_MS = 500;

/** ops-run's barrier _id (apps/ops-run/src/commands.ts SYNC_BARRIER_ID_PATTERN): never a 24-hex id. */
export const BARRIER_ID_PATTERN = /^barrier-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
/** The database shape of src/config.ts. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
/** ops-run's printed operation_time, `Timestamp(<t>, <i>)`, with no leading zeros. */
const PRINTED_TS = /^Timestamp\((0|[1-9][0-9]{0,9}), (0|[1-9][0-9]{0,9})\)$/;

export type BarrierErrorCode =
  /** A database, id, clusterTime or bound outside its shape; nothing was read. */
  | "barrier-invalid"
  /** Not applied within the bound: the bridge is stopped or behind. */
  | "barrier-timeout"
  /** The store is HALTED. */
  | "barrier-halted"
  /** The store is RESEED_REQUIRED. */
  | "barrier-reseed-required"
  /** sync.checkpoint has no row: the bridge was never initialised. */
  | "barrier-not-initialised";

/** A barrier wait that did not reach lag 0. The message is the code alone. */
export class BarrierError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: BarrierErrorCode;

  constructor(code: BarrierErrorCode) {
    super(code);
    this.name = "BarrierError";
    this.code = code;
  }
}

/** One barrier, as ops-run's sync-barrier step wrote and printed it. */
export interface Barrier {
  /** The database that holds sync_barrier. */
  readonly database: string;
  /** The barrier document's _id (`applied: barrier_id ...`). */
  readonly id: string;
  /** The insert's operationTime (`applied: operation_time ...`): the clusterTime of its change event. */
  readonly clusterTime: OplogTs;
}

export interface BarrierWaitOptions {
  /** The bound, in milliseconds: a whole number from 1 to MAX_BARRIER_WAIT_MS. */
  readonly timeoutMs: number;
  /** The pause between two reads; 500 ms by default. */
  readonly intervalMs?: number;
  /** Tests inject a fake clock and pause; real timers by default. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface BarrierLag0 {
  readonly lag: 0;
  /** The barrier's raw.docs cluster_time. */
  readonly appliedAt: OplogTs;
  /** The last committed group's clusterTime when lag 0 was read. */
  readonly checkpointAt: OplogTs;
  /** Time waited: the larger of the clock and the pauses taken. */
  readonly waitedMs: number;
  /** Reads sent, the last one included. */
  readonly polls: number;
}

/**
 * The barrier's clusterTime from ops-run's printed `operation_time`,
 * `Timestamp(<t>, <i>)` exactly. Throws BarrierError barrier-invalid for any
 * other text, a zero time or one the int64 columns cannot order.
 */
export function parseOperationTime(text: string): OplogTs {
  const match = typeof text === "string" ? PRINTED_TS.exec(text) : null;
  if (match === null) throw new BarrierError("barrier-invalid");
  const ts = { t: Number(match[1]), i: Number(match[2]) };
  orderable(ts);
  return ts;
}

/** The clusterTime as the int64 the sync tables hold; barrier-invalid when it is zero or out of range. */
function orderable(ts: OplogTs): bigint {
  let value: bigint;
  try {
    value = tsToInt64(ts);
  } catch {
    throw new BarrierError("barrier-invalid");
  }
  if (ts.t === 0) throw new BarrierError("barrier-invalid");
  return value;
}

function isBound(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

/**
 * `read`, or BarrierError barrier-timeout once `ms` pass without its answer.
 * The read goes on; Promise.race holds its late answer or error, so neither
 * surfaces.
 */
async function within<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BarrierError("barrier-timeout")), ms);
  });
  try {
    return await Promise.race([read, expired]);
  } finally {
    clearTimeout(timer);
  }
}

interface PollRow extends Record<string, unknown> {
  readonly state: string;
  readonly checkpoint_ct: bigint | null;
  readonly barrier_ct: bigint | null;
}

/**
 * Waits until `barrier` is applied, polling every `intervalMs` up to
 * `timeoutMs`; each read must answer within what is left of `timeoutMs`.
 * Resolves to lag 0 with both clusterTimes; rejects with a BarrierError
 * (barrier-invalid before any read, barrier-timeout at the bound,
 * barrier-halted, barrier-reseed-required or barrier-not-initialised at
 * once) or with the SqlError of a failed read.
 */
export async function waitForBarrier(sql: SqlQueryable, barrier: Barrier, options: BarrierWaitOptions): Promise<BarrierLag0> {
  const { database, id, clusterTime } = barrier;
  if (typeof database !== "string" || !DATABASE_NAME.test(database) || SERVER_DATABASES.has(database)) {
    throw new BarrierError("barrier-invalid");
  }
  if (typeof id !== "string" || !BARRIER_ID_PATTERN.test(id)) throw new BarrierError("barrier-invalid");
  const target = orderable(clusterTime);
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!isBound(options.timeoutMs, MAX_BARRIER_WAIT_MS) || !isBound(intervalMs, MAX_BARRIER_WAIT_MS)) {
    throw new BarrierError("barrier-invalid");
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;

  const ns = `${database}.${BARRIER_COLLECTION}`;
  const key = BSON.serialize({ _id: id });
  const started = now();
  let slept = 0;
  for (let polls = 1; ; polls += 1) {
    // A read is sent only while some of the bound is left, and must answer within it.
    const left = options.timeoutMs - Math.max(now() - started, slept);
    if (left <= 0) throw new BarrierError("barrier-timeout");
    // One statement, so the checkpoint and raw.docs come from one snapshot.
    const { rows } = await within(
      sql.query<PollRow>(
        `SELECT c.state,
                (SELECT group_max_cluster_time FROM sync.checkpoint_history ORDER BY seq DESC LIMIT 1) AS checkpoint_ct,
                (SELECT cluster_time FROM raw.docs WHERE ns = $1::text AND id = $2::bytea) AS barrier_ct
         FROM sync.checkpoint c WHERE c.id = 1`,
        [ns, key],
      ),
      left,
    );
    const row = rows[0];
    if (row === undefined) throw new BarrierError("barrier-not-initialised");
    if (row.state === "HALTED") throw new BarrierError("barrier-halted");
    if (row.state === "RESEED_REQUIRED") throw new BarrierError("barrier-reseed-required");
    const waitedMs = Math.max(now() - started, slept);
    if (row.barrier_ct !== null && row.checkpoint_ct !== null && row.barrier_ct >= target && row.checkpoint_ct >= target) {
      return { lag: 0, appliedAt: int64ToTs(row.barrier_ct), checkpointAt: int64ToTs(row.checkpoint_ct), waitedMs, polls };
    }
    if (waitedMs >= options.timeoutMs) throw new BarrierError("barrier-timeout");
    const pause = Math.min(intervalMs, options.timeoutMs - waitedMs);
    await sleep(pause);
    slept += pause;
  }
}
