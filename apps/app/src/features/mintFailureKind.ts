import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";

/**
 * What kind of mint failure the member is looking at.
 *
 * The overlay used to pick its wording from whether an `onRetry` callback had
 * been passed, which made the copy a side effect of a decision taken three
 * files away. A hard failure that happened to be classed retryable therefore
 * rendered as "did not activate in time — trying again usually works", above a
 * button that could never succeed.
 *
 * Naming the kind separates the two questions the UI actually has: what do we
 * tell the member, and may they retry.
 */
export type MintFailureKind = "transient" | "provider" | "unrecoverable";

/**
 * A 503 from the mint is not a transient server error.
 *
 * It is returned when a reservation is stuck in `provider_started` with an
 * expired lease. `markProviderStarted` unsets the TTL, nothing in the state
 * machine reclaims that status, and the only remedy — the reconciliation
 * script — refuses to run outside dev/staging. So it is permanent for that
 * member × offer until an operator intervenes: the one status that must never
 * be advertised as retryable.
 */
const UNRECOVERABLE_SERVER_STATUS = 503;

/**
 * Deterministic for this member and offer: retrying reproduces them exactly.
 */
const UNRECOVERABLE_REASONS: ReadonlySet<MintFallbackReason> =
  new Set<MintFallbackReason>([
    "missing_auth",
    "missing_ids",
    "unauthorized",
    // #1359 — a 428 consent gate clears only when the member accepts the
    // current Terms. Retrying the mint reproduces it exactly, so it belongs
    // here rather than in the trailing `provider` branch.
    "terms_required",
    "invalid_url",
    "http_error",
  ]);

export function mintFailureKind(
  reason: MintFallbackReason,
  status?: number,
): MintFailureKind {
  if (UNRECOVERABLE_REASONS.has(reason)) return "unrecoverable";
  if (reason === "timeout" || reason === "network_error") return "transient";
  if (reason === "server_error") {
    return status === UNRECOVERABLE_SERVER_STATUS ? "unrecoverable" : "provider";
  }
  // `rate_limited` — self-heals inside the guard's window.
  return "provider";
}

/** Whether to offer a retry at all. */
export function isRetryableMintFailure(
  reason: MintFallbackReason,
  status?: number,
): boolean {
  return mintFailureKind(reason, status) !== "unrecoverable";
}
