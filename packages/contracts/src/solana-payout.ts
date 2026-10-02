/**
 * Solana USDC payout rail, contract v0 (gogocash-public `docs/CONTRACT.md`).
 *
 * Stable `code` values in the rail's `{ statusCode, code, message }` error
 * bodies: every code of §7.2 (member routes) and §7.3 (admin refusals), plus
 * the reused `IDEMPOTENCY_KEY_EFFECT_MISMATCH`. The API spreads this list into
 * the global exception filter's allowlist, so a coded refusal reaches the
 * client with its code. Clients branch on `code`, never on `message`.
 *
 * The validated extras of §7 part (b) (`reason`, `unavailable_reason`,
 * `active_withdrawal_id`, ...) pass through a separate per-code, per-field
 * check in the API filter (`solana-withdraw-error-extras.ts`); a code here
 * alone never lets an extra field through.
 */
export const SOLANA_WITHDRAW_ERROR_CODES = [
  // §7.2, member routes.
  "SOLANA_CURRENCY_UNSUPPORTED",
  "SOLANA_AMOUNT_OUT_OF_RANGE",
  "SOLANA_INSUFFICIENT_BALANCE",
  "SOLANA_RECIPIENT_INVALID",
  "SOLANA_IDEMPOTENCY_KEY_INVALID",
  "SOLANA_INVALID_ID",
  "SOLANA_ADDRESS_MISMATCH",
  "SOLANA_SIGNED_MESSAGE_MISMATCH",
  "SOLANA_SIGNATURE_INVALID",
  "SOLANA_CHALLENGE_NOT_FOUND",
  "SOLANA_WITHDRAWAL_NOT_FOUND",
  "SOLANA_ACTIVE_CLAIM",
  "SOLANA_RECIPIENT_IN_USE",
  "SOLANA_RECIPIENT_NOT_ALLOWED",
  "SOLANA_DAILY_LIMIT",
  "SOLANA_QUOTE_CHANGED",
  "SOLANA_CHALLENGE_CONSUMED",
  "SOLANA_CONFLICT",
  "SOLANA_CHALLENGE_EXPIRED",
  "SOLANA_RAIL_UNAVAILABLE",
  "SOLANA_QUOTE_UNAVAILABLE",
  "SOLANA_OUTCOME_UNKNOWN",
  "SOLANA_RELEASE_NOT_PROVABLE",
  "SOLANA_WALLET_FROZEN",
  // §7.3, admin refusals.
  "SOLANA_ADMIN_REASON_INVALID",
  "SOLANA_ALLOWLIST_WALLET_INVALID",
  "SOLANA_ALLOWLIST_ENTRY_NOT_FOUND",
  "SOLANA_ALLOWLIST_ENTRY_EXISTS",
  "SOLANA_ADMIN_STATE_CONFLICT",
  "SOLANA_ADMIN_ACK_MISMATCH",
  "SOLANA_LATCH_NOT_SET",
  // §7.2: the existing code constant, reused by the rail's replay rule.
  "IDEMPOTENCY_KEY_EFFECT_MISMATCH",
] as const;
export type SolanaWithdrawErrorCode =
  (typeof SOLANA_WITHDRAW_ERROR_CODES)[number];
