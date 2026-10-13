// The admin read model's freshness gate (W1 Gate-1 Q5, recommended answer;
// snapshot v2 since W1 S4a). Nest re-reads the admin row on every request;
// the Worker reads the bridge's mirror of it, so it trusts the mirror only
// while all of these hold, and answers AuthAdminGuard's own 503 otherwise:
//
// 1. The bridge is STREAMING: a halt, a re-seed or no checkpoint is refused.
// 2. No auth collection (useradmins, admin_roles, admin_regions) has a
//    forward pause or an ownership row. While one does, the bridge still
//    commits groups but the mirror may not follow Mongo for that collection
//    (README, remaining gaps, item 7).
// 3. The bridge's caught-up heartbeat is at most ADMIN_FRESHNESS_MS old and
//    at most ADMIN_CLOCK_SKEW_MS ahead, both on the database clock. The
//    bridge writes it about once a second while it is caught up with Mongo,
//    so a quiet database stays fresh, and a stopped or crashed bridge,
//    which writes none, is refused 5 s after its last one and from then on:
//    its age only grows. Mongo's clock is never read (items 1 and 10).
// 4. The database clock the snapshot read is within ADMIN_DB_CLOCK_SKEW_MS of
//    the Worker's own clock, read just before the query and just after its
//    answer, so a cached or replayed snapshot (which carries its old clock),
//    or a database clock stepped back, is refused (item 6).
//
// A revoked or demoted admin is therefore refused within about 8 s, whatever
// Mongo's clock says: the 5 s age, plus under 3 s between a Mongo write and
// the heartbeat that attests the bridge applied it.
import { ADMIN_SESSION_UNAVAILABLE, serviceUnavailableException } from "../../../../packages/workers-kernel/src/index.ts";

/** N in the founder's Gate-1 Q5. A constant, not a variable: a misconfigured value must not widen the revocation window. */
export const ADMIN_FRESHNESS_MS = 5_000;

/**
 * How far ahead of the snapshot's database clock the heartbeat may be stamped
 * (a negative age): a heartbeat committed while the snapshot's statement was
 * starting. Further ahead, the database clock stepped back or another
 * server's clock stamped it. A constant, like ADMIN_FRESHNESS_MS.
 */
export const ADMIN_CLOCK_SKEW_MS = 1_000;

/**
 * How far the snapshot's database clock may sit outside the Worker's clock
 * reads around the query. A constant, like ADMIN_FRESHNESS_MS.
 */
export const ADMIN_DB_CLOCK_SKEW_MS = 2_000;

/** The mirror's freshness for one request: the session snapshot's bridge part and the Worker clock around its read. */
export interface BridgeFreshness {
  /** sync.checkpoint.state; null when the bridge was never initialised. */
  readonly state: string | null;
  /** The database clock less the bridge's caught-up heartbeat, in ms; null before the first heartbeat. */
  readonly heartbeatAgeMs: number | null;
  /** The auth collections the mirror may not follow: each has a forward pause or an ownership row. */
  readonly withheld: readonly string[];
  /** The database clock (statement_timestamp()) the snapshot was read at, in ms since the epoch. */
  readonly dbNowMs: number;
  /** The Worker clock just before the snapshot query was sent. */
  readonly sentAtMs: number;
  /** The Worker clock just after its answer arrived. */
  readonly receivedAtMs: number;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Every condition must hold; each is written so that a value that is not a finite number fails it. */
function isFresh(bridge: BridgeFreshness, limitMs: number): boolean {
  const { state, heartbeatAgeMs, withheld, dbNowMs, sentAtMs, receivedAtMs } = bridge;
  if (state !== "STREAMING") return false;
  if (!Array.isArray(withheld) || withheld.length !== 0) return false;
  if (!isFiniteNumber(heartbeatAgeMs) || !(heartbeatAgeMs >= -ADMIN_CLOCK_SKEW_MS && heartbeatAgeMs <= limitMs)) return false;
  if (!isFiniteNumber(dbNowMs) || !isFiniteNumber(sentAtMs) || !isFiniteNumber(receivedAtMs) || !(sentAtMs <= receivedAtMs)) return false;
  return dbNowMs >= sentAtMs - ADMIN_DB_CLOCK_SKEW_MS && dbNowMs <= receivedAtMs + ADMIN_DB_CLOCK_SKEW_MS;
}

/**
 * Passes only a STREAMING bridge with no auth collection withheld, whose
 * heartbeat is at most limitMs old and at most ADMIN_CLOCK_SKEW_MS ahead on
 * the database clock, read while the database clock was within
 * ADMIN_DB_CLOCK_SKEW_MS of the Worker's; throws AuthAdminGuard's 503 otherwise.
 */
export function assertBridgeFresh(bridge: BridgeFreshness, limitMs: number = ADMIN_FRESHNESS_MS): void {
  if (isFresh(bridge, limitMs)) return;
  throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
}
