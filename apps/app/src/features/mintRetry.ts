/**
 * One automatic retry for a failed or stalled affiliate mint.
 *
 * A user gesture (Shop Now, coupon, manual Try again, post-login resume)
 * may start at most one automatic retry. The next failure or stall shows
 * the continue state. Guests never sit on that wall: login_required goes
 * to the existing login-then-mint path.
 */

import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";
import { mintFailureKind } from "@mobile/features/mintFailureKind";

export const MINT_AUTO_RETRY_LIMIT = 1;

/**
 * Whether a failed mint may be retried without a tap.
 *
 * Only the `transient` kind (`timeout`, `network_error`). The mint the client
 * gave up on finishes server-side, so the retry is a cache read.
 *
 * A `provider` failure is not retried automatically, because the API has
 * already fenced the mint:
 * - 502 `PROVIDER_UNAVAILABLE` (provider timeout or 5xx): the reservation
 *   stays `provider_started` for its 120 s lease, so a retry polls for the
 *   full 20 s and still fails.
 * - 502 `PROVIDER_REJECTED` and 429 `PROVIDER_RATE_LIMITED`: the reservation
 *   is rejected with a 30 s cooldown, so a retry gets a 422 at once.
 * - 429 `RATE_LIMITED` (our own guard): the client must wait
 *   `retryAfterSeconds`, not fire straight back into the same limit.
 * The member keeps the manual Try again for all of these.
 */
export function isAutoRetryableMintFailure(
  reason: MintFallbackReason,
  status?: number,
): boolean {
  return mintFailureKind(reason, status) === "transient";
}

export type MintRecoveryStage =
  | "affiliate_link_failed"
  | "redirect_stalled"
  | "login_required";

export type MintRecoveryAction =
  | "login_then_mint"
  | "auto_retry"
  | "show_continue";

export function decideMintRecovery(input: {
  stage: MintRecoveryStage;
  /** Automatic retries already started for this user gesture. */
  retriesUsed: number;
  isGuest: boolean;
  /** False for consent, quota, unverified destinations, and other dead ends. */
  retryable: boolean;
}): MintRecoveryAction {
  if (input.stage === "login_required" || input.isGuest) {
    return "login_then_mint";
  }
  const failedOrStalled =
    input.stage === "affiliate_link_failed" ||
    input.stage === "redirect_stalled";
  if (
    failedOrStalled &&
    input.retryable &&
    input.retriesUsed < MINT_AUTO_RETRY_LIMIT
  ) {
    return "auto_retry";
  }
  return "show_continue";
}
