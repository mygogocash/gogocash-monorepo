// The admin read model's freshness gate (W1 Gate-1 Q5, recommended answer).
// Nest re-reads the admin row on every request; the Worker reads the bridge's
// mirror of it, so it trusts the mirror only while the forward bridge has
// applied Mongo's writes up to at most ADMIN_FRESHNESS_MS ago, with up to
// ADMIN_CLOCK_SKEW_MS of clock skew. Anything else is the guard's own 503, so
// a revoked or demoted admin is refused within that bound. A stopped bridge
// whose last group runs further ahead can pass for a while (README, remaining
// gaps, item 10).
import { ADMIN_SESSION_UNAVAILABLE, serviceUnavailableException } from "../../../../packages/workers-kernel/src/index.ts";

/** N in the founder's Gate-1 Q5. A constant, not a variable: a misconfigured value must not widen the revocation window. */
export const ADMIN_FRESHNESS_MS = 5_000;

/**
 * How far the last applied group's cluster time may sit ahead of the database
 * clock (a negative lag): the clock skew allowed between the Mongo primary and
 * Postgres. A group stamped further ahead is refused until the database clock
 * comes within this skew of it; a stopped bridge on such a group then passes
 * until 5 s past its stamp (README, remaining gaps, item 10). A constant, like
 * ADMIN_FRESHNESS_MS.
 */
const ADMIN_CLOCK_SKEW_MS = 1_000;

export interface BridgeFreshness {
  /** sync.checkpoint.state; null when the bridge was never initialised. */
  readonly state: string | null;
  /** The database clock minus the last applied group's cluster time; null before the first group. */
  readonly lagMs: number | null;
}

/**
 * Passes only a STREAMING bridge whose last applied group is at most limitMs
 * behind the database clock and at most ADMIN_CLOCK_SKEW_MS ahead of it;
 * throws AuthAdminGuard's 503 otherwise.
 */
export function assertBridgeFresh(bridge: BridgeFreshness, limitMs: number = ADMIN_FRESHNESS_MS): void {
  const { state, lagMs } = bridge;
  if (state === "STREAMING" && typeof lagMs === "number" && Number.isFinite(lagMs) && lagMs >= -ADMIN_CLOCK_SKEW_MS && lagMs <= limitMs) return;
  throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
}
