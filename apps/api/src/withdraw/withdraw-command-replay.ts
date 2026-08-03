/**
 * Decides whether a bank-transfer withdrawal command bound to a customer's
 * `Idempotency-Key` may be REPLAYED, or must be refused (#1351).
 *
 * ## Why this is not just a status check
 *
 * The client persists its idempotency key in secure storage keyed by a hash of
 * the withdrawal EFFECT — bank + account + amount (`withdrawCommandStorage.ts`
 * `commandSlot`). So the same key is deterministically reused every time the
 * customer withdraws the same amount to the same account, and it is only
 * cleared once a response is confirmed. A single lost response (mobile drop,
 * gateway timeout) leaves that key stored indefinitely.
 *
 * The server lookup for a supplied key is `{user_id, idempotency_key}` — no
 * status filter and no time bound, unlike the legacy no-header branch beside it
 * which carefully excludes rejected rows and anything older than 24h. So weeks
 * later, when the customer withdraws that same amount again, the server matched
 * the ORIGINAL row — by then already paid — and returned it as
 * `{status:'success', reused:true}`. The app's success gate accepted it, cleared
 * the stored command and showed a success state. No new withdrawal existed.
 * The customer had submitted a request and would never receive the money.
 *
 * ## Why the fix is here and not in the query
 *
 * Narrowing the lookup (adding a 24h window, as the legacy branch has) does not
 * work: `uniq_withdraw_user_idempotency_key` makes a second row with that key
 * un-insertable, so a windowed lookup would find nothing and then die on a
 * duplicate-key error. The row must still be FOUND; what has to change is what
 * we conclude from it. A row that is still `pending` is a genuine in-flight
 * retry and replays exactly as before. A row that has reached any terminal
 * state cannot satisfy a new request, and answering "success" for it is the
 * money-losing outcome — so it is refused, loudly, with a code the client can
 * act on by discarding the stale key.
 */
import { canonicalWithdrawStatus } from './withdraw-status';

/** Client-actionable: discard the stored key and resubmit with a fresh one. */
export const WITHDRAW_COMMAND_REPLAY_SETTLED_CODE =
  'IDEMPOTENCY_KEY_ALREADY_SETTLED' as const;

/** The key is bound to a materially different withdrawal. Not retryable. */
export const WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE =
  'IDEMPOTENCY_KEY_EFFECT_MISMATCH' as const;

export type WithdrawCommandReplayDecision =
  | { kind: 'replay' }
  | {
      kind: 'conflict';
      code:
        | typeof WITHDRAW_COMMAND_REPLAY_SETTLED_CODE
        | typeof WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE;
      message: string;
    };

export function decideWithdrawCommandReplay(input: {
  storedEffectHash?: string | null;
  incomingEffectHash: string;
  storedStatus: unknown;
}): WithdrawCommandReplayDecision {
  // Checked first: a mismatched hash means this key never described the money
  // in front of us, which is a stronger objection than "it is already settled".
  // An absent stored hash is treated as a mismatch rather than a match — a row
  // written before effect hashes existed cannot prove it represents the same
  // payout, and guessing on the money path is exactly what this module exists
  // to stop.
  if (
    !input.storedEffectHash ||
    input.storedEffectHash !== input.incomingEffectHash
  ) {
    return {
      kind: 'conflict',
      code: WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE,
      message:
        'This Idempotency-Key is already bound to a different withdrawal.',
    };
  }

  // Only a still-pending command is a genuine in-flight retry.
  if (canonicalWithdrawStatus(input.storedStatus) !== 'pending') {
    return {
      kind: 'conflict',
      code: WITHDRAW_COMMAND_REPLAY_SETTLED_CODE,
      // Deliberately says "already" and not "failed": the customer's earlier
      // withdrawal really did go through, and copy implying failure would be
      // false and would generate a second support ticket.
      message:
        'This withdrawal request was already completed. Start a new withdrawal to send another payout.',
    };
  }

  return { kind: 'replay' };
}
