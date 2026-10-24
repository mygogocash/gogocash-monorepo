/**
 * Guards an "add cashback" request before it credits a user's wallet:
 * the amount must parse to a positive (finite) number, and a reason is required.
 */
export function isValidCashbackAddition(
  amount: string,
  reason: string,
): boolean {
  const value = Number(amount);
  return Number.isFinite(value) && value > 0 && reason.trim().length > 0;
}

/** #3479: the API's freeze/unfreeze reason bounds, after trimming. */
export const WALLET_FREEZE_REASON_MIN = 5;
export const WALLET_FREEZE_REASON_MAX = 500;

export function isValidWalletFreezeReason(reason: string): boolean {
  const length = reason.trim().length;
  return (
    length >= WALLET_FREEZE_REASON_MIN && length <= WALLET_FREEZE_REASON_MAX
  );
}
