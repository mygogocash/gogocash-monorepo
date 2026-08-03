import { ApiError } from "@mobile/api/client";

/**
 * Server code meaning: the Idempotency-Key we sent is bound to a withdrawal
 * that has already been settled, so it cannot be replayed (#1351).
 *
 * Must stay identical to `WITHDRAW_COMMAND_REPLAY_SETTLED_CODE` in
 * apps/api/src/withdraw/withdraw-command-replay.ts.
 */
export const WITHDRAW_COMMAND_ALREADY_SETTLED_CODE =
  "IDEMPOTENCY_KEY_ALREADY_SETTLED";

/**
 * True when a withdrawal failed because our STORED command key is stale and
 * should be discarded so the customer can resubmit with a fresh one.
 *
 * Why the client needs this at all: the pending-command key is stored under a
 * hash of the withdrawal effect (bank + account + amount), so it is reused for
 * every withdrawal of the same amount to the same account and is only cleared
 * once a response is confirmed. A single lost response strands the key. Now
 * that the server refuses to replay a settled command, that stranded key would
 * make every future repeat of the same withdrawal fail forever — so recognising
 * this specific code and dropping the key is what turns a dead end into a
 * self-healing retry.
 *
 * Deliberately narrow. `IDEMPOTENCY_KEY_EFFECT_MISMATCH` is NOT included: that
 * code means the key describes different money, and discarding it would let the
 * client mint a fresh key and book a SECOND payout — the exact double-spend
 * idempotency exists to prevent. The status is pinned to 409 for the same
 * reason: a 5xx carrying this code is an unknown outcome, and dropping the key
 * on an unknown outcome risks duplicating a payout that may have committed.
 */
export function isStaleWithdrawCommandError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === WITHDRAW_COMMAND_ALREADY_SETTLED_CODE
  );
}
