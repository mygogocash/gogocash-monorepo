/**
 * The money actions a Play Integrity token can be bound to.
 *
 * One list, shared by the challenge DTO (which action the nonce is minted
 * for), the route decorator (which action the guard expects) and the verdict
 * records (which action a verdict was about). A nonce minted for one action is
 * refused on every other, so a token obtained for a cheap action cannot be
 * replayed against a payout.
 */
export const PLAY_INTEGRITY_ACTIONS = [
  'withdraw.create',
  'withdraw.signature',
  'withdraw.manual',
  'withdraw.bank_transfer',
  'withdraw.method_create',
  'withdraw.method_update',
  'withdraw.payout_details',
  // #2988 — the Solana USDC submit (contract v0 §7.1). Always used with
  // tokenOptional: a dApp Store build can never be Play-recognised.
  'withdraw.solana_submit',
] as const;

export type PlayIntegrityActionName = (typeof PLAY_INTEGRITY_ACTIONS)[number];

export function isPlayIntegrityAction(
  value: unknown,
): value is PlayIntegrityActionName {
  return (
    typeof value === 'string' &&
    (PLAY_INTEGRITY_ACTIONS as readonly string[]).includes(value)
  );
}
