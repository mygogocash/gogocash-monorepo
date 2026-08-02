import type { WithdrawBlockedProps } from "@gogocash/analytics-schema";

/**
 * Client-side withdraw funnel telemetry mapping.
 * Pure helpers — no amount raw values, no account numbers.
 */

export type WithdrawFormTelemetry = {
  field_name: string;
  error_type: string;
  /** Present for min / insufficient — also emit `withdraw_blocked`. */
  block_reason?: WithdrawBlockedProps["block_reason"];
};

/**
 * Map `evaluateWithdraw` error copy onto schema-safe form_error (+ optional block).
 * Exact amounts never leave this helper.
 */
export function mapWithdrawFormError(
  error: string | null | undefined,
): WithdrawFormTelemetry | null {
  if (!error) {
    return null;
  }
  switch (error) {
    case "Please enter a valid withdrawal amount.":
      return { field_name: "amount", error_type: "invalid_amount" };
    case "Minimum withdrawal is {min} THB.":
      return {
        field_name: "amount",
        error_type: "min_amount",
        block_reason: "min_amount",
      };
    case "Insufficient available balance.":
      // Align with server mapWithdrawBlockReason(insufficient_balance → risk).
      return {
        field_name: "amount",
        error_type: "insufficient_balance",
        block_reason: "risk",
      };
    case "Select a payout method before confirming withdrawal.":
      return { field_name: "method", error_type: "no_method" };
    default:
      return { field_name: "form", error_type: "unknown" };
  }
}

/** Fixed client failure reasons — never free-text / API message bodies. */
export const WITHDRAW_CLIENT_FAILURE_REASON = {
  INVALID_CONFIRMATION: "invalid_confirmation",
  SESSION_CHANGED: "session_changed",
  NO_SESSION: "no_session",
  NETWORK: "network",
  UNKNOWN: "unknown",
} as const;

export type WithdrawClientFailureReason =
  (typeof WITHDRAW_CLIENT_FAILURE_REASON)[keyof typeof WITHDRAW_CLIENT_FAILURE_REASON];

export function mapWithdrawClientFailure(
  error: unknown,
): WithdrawClientFailureReason {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";

  if (message.includes("invalid confirmation")) {
    return WITHDRAW_CLIENT_FAILURE_REASON.INVALID_CONFIRMATION;
  }
  if (message.includes("signed-in account changed")) {
    return WITHDRAW_CLIENT_FAILURE_REASON.SESSION_CHANGED;
  }
  if (message.includes("No mobile session store")) {
    return WITHDRAW_CLIENT_FAILURE_REASON.NO_SESSION;
  }
  if (
    error instanceof TypeError ||
    /network|fetch|Failed to fetch|timeout/i.test(message)
  ) {
    return WITHDRAW_CLIENT_FAILURE_REASON.NETWORK;
  }
  return WITHDRAW_CLIENT_FAILURE_REASON.UNKNOWN;
}
