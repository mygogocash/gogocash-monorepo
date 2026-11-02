/**
 * One automatic retry for a failed or stalled affiliate mint.
 *
 * A user gesture (Shop Now, coupon, manual Try again, post-login resume)
 * may start at most one automatic retry. The next failure or stall shows
 * the continue state. Guests never sit on that wall: login_required goes
 * to the existing login-then-mint path.
 */

export const MINT_AUTO_RETRY_LIMIT = 1;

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
