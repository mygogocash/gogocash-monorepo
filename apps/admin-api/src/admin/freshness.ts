// The admin read model's freshness gate (W1 Gate-1 Q5, recommended answer).
// Nest re-reads the admin row on every request; the Worker reads the bridge's
// mirror of it, so it trusts the mirror only while the forward bridge has
// applied Mongo's writes up to at most ADMIN_FRESHNESS_MS ago. Anything else
// is the guard's own 503, so a revoked or demoted admin is refused within
// that bound, never served from stale data.
import { ADMIN_SESSION_UNAVAILABLE, serviceUnavailableException } from "../../../../packages/workers-kernel/src/index.ts";

/** N in the founder's Gate-1 Q5. A constant, not a variable: a misconfigured value must not widen the revocation window. */
export const ADMIN_FRESHNESS_MS = 5_000;

export interface BridgeFreshness {
  /** sync.checkpoint.state; null when the bridge was never initialised. */
  readonly state: string | null;
  /** The database clock minus the last applied group's cluster time; null before the first group. */
  readonly lagMs: number | null;
}

/** Passes only a STREAMING bridge whose last applied group is within the bound; throws AuthAdminGuard's 503 otherwise. */
export function assertBridgeFresh(bridge: BridgeFreshness, limitMs: number = ADMIN_FRESHNESS_MS): void {
  const { state, lagMs } = bridge;
  if (state === "STREAMING" && typeof lagMs === "number" && Number.isFinite(lagMs) && lagMs <= limitMs) return;
  throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
}
