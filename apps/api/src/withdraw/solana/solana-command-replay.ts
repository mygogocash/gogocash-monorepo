import { createHash } from 'node:crypto';

import { WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE } from '../withdraw-command-replay';

/**
 * #2988 — the Solana submit's replay rule (contract v0 §7.4, decision D-A3),
 * the rail's counterpart of `decideWithdrawCommandReplay`.
 *
 * The key is `solana-<challenge_id>` and is single-use per challenge: one
 * challenge produces at most one row, ever (the challenge burn CAS,
 * `uniq_withdraw_solana_payout_id` and `uniq_withdraw_user_idempotency_key`
 * back that). So the same key with the same effect returns the row in ANY
 * status, including `paid` and `rejected`: the opposite of the bank lane's
 * `IDEMPOTENCY_KEY_ALREADY_SETTLED`, and safe only because this key can never
 * describe a second payout. Only an effect mismatch is a conflict.
 */

/** §7.1 submit step 1: the header grammar, exact and case-sensitive. */
export const SOLANA_IDEMPOTENCY_KEY_PATTERN = /^solana-[0-9a-f]{24}$/;

const EFFECT_DOMAIN = 'gogocash-solana-withdraw-effect-v0';

/**
 * `sha256("gogocash-solana-withdraw-effect-v0\n" + challenge_id + "\n" +
 * address + "\n" + signature)` as lowercase hex (§7.4). The inputs are the
 * request's own strings, never re-encoded or case-folded: strict base58 has
 * exactly one encoding per value, so a retry cannot cause a false mismatch.
 * Null when any input is not a string (it can then never equal a stored hash).
 */
export function solanaWithdrawEffectHash(input: {
  challengeId: unknown;
  address: unknown;
  signature: unknown;
}): string | null {
  const { challengeId, address, signature } = input;
  if (
    typeof challengeId !== 'string' ||
    typeof address !== 'string' ||
    typeof signature !== 'string'
  ) {
    return null;
  }
  return createHash('sha256')
    .update(
      `${EFFECT_DOMAIN}\n${challengeId}\n${address}\n${signature}`,
      'utf8',
    )
    .digest('hex');
}

export type SolanaCommandReplayDecision =
  | { readonly kind: 'replay' }
  | {
      readonly kind: 'conflict';
      readonly code: typeof WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE;
      readonly message: string;
    };

const MISMATCH: SolanaCommandReplayDecision = {
  kind: 'conflict',
  code: WITHDRAW_COMMAND_REPLAY_MISMATCH_CODE,
  message: 'This Idempotency-Key is already bound to a different withdrawal.',
};

/**
 * `decideSolanaCommandReplay` (§7.4). `storedStatus` is accepted and ignored
 * on purpose: the status never decides a Solana replay. A row of another lane
 * that happens to carry the same key text, or a row with no stored hash,
 * cannot prove it is this payout, so it is a mismatch.
 */
export function decideSolanaCommandReplay(input: {
  storedMethod: unknown;
  storedEffectHash?: string | null;
  incomingEffectHash: string | null;
  storedStatus?: unknown;
}): SolanaCommandReplayDecision {
  if (
    input.storedMethod !== 'solana_usdc' ||
    !input.storedEffectHash ||
    !input.incomingEffectHash ||
    input.storedEffectHash !== input.incomingEffectHash
  ) {
    return MISMATCH;
  }
  return { kind: 'replay' };
}
