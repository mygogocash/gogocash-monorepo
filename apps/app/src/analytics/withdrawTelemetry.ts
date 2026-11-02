import type { WithdrawBlockedProps } from "@gogocash/analytics-schema";
import {
  PAYOUT_ACCOUNT_RETURNED_CODE,
  PAYOUT_ACCOUNT_RETURNED_USER_COPY,
} from "@mobile/withdraw/payoutDetailCorrection";
import { payoutWalletErrorCopy } from "@mobile/withdraw/payoutWalletStepUp";

/**
 * Client-side withdraw funnel telemetry mapping.
 * Pure helpers — no amount raw values, no account numbers.
 *
 * #2515 — `block_reason=risk` is the schema label for frozen-wallet and
 * insufficient-balance blocks. The member never sees the enum; they see
 * these closed English strings, then `tc()`.
 */
export const WITHDRAW_FROZEN_USER_COPY =
  "Your wallet is frozen. Contact support before withdrawing.";

// #3113: `409 PAYOUT_ACCOUNT_RETURNED`, matched on the code. Re-exported so
// withdraw screens keep one import for their failure copy.
export { PAYOUT_ACCOUNT_RETURNED_CODE, PAYOUT_ACCOUNT_RETURNED_USER_COPY };

const INSUFFICIENT_CLIENT_COPY = "Insufficient available balance.";
const INSUFFICIENT_SERVER_COPY = "Insufficient cashback balance.";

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
    case INSUFFICIENT_CLIENT_COPY:
      // Align with server mapWithdrawBlockReason(insufficient_balance → risk).
      return {
        field_name: "amount",
        error_type: "insufficient_balance",
        block_reason: "risk",
      };
    case WITHDRAW_FROZEN_USER_COPY:
      return {
        field_name: "form",
        error_type: "wallet_frozen",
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

/**
 * Closed user copy for known withdraw API/client failures. Never returns the
 * raw provider string unless it is already one of our catalog English lines.
 * Unknown 4xx stays null so the call site can use the generic fallback.
 */
export function userCopyForWithdrawFailure(error: unknown): string | null {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (message === WITHDRAW_FROZEN_USER_COPY) {
    return WITHDRAW_FROZEN_USER_COPY;
  }
  if (
    error instanceof Error &&
    (error as { code?: unknown }).code === PAYOUT_ACCOUNT_RETURNED_CODE
  ) {
    return PAYOUT_ACCOUNT_RETURNED_USER_COPY;
  }
  if (message === INSUFFICIENT_SERVER_COPY || message === INSUFFICIENT_CLIENT_COPY) {
    return INSUFFICIENT_CLIENT_COPY;
  }
  // #4661: the manual MiniPay payout wallet codes, matched on the code.
  return payoutWalletErrorCopy(error);
}
