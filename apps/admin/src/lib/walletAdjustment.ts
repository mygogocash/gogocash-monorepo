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

export type RewardCreditKind = "prize" | "giveaway" | "compensation";

/**
 * #3483: "Add extra cashback" writes the one reward record, so it needs a
 * type, a free-text reason, at most 2 decimals (the Create Reward money
 * rule), and a reference when it is a compensation.
 */
export function isValidRewardCredit(input: {
  amount: string;
  kind: RewardCreditKind | "";
  reason: string;
  reference: string;
}): boolean {
  if (!isValidCashbackAddition(input.amount, input.reason)) return false;
  if (!/^\d+(\.\d{1,2})?$/.test(input.amount.trim())) return false;
  if (!input.kind) return false;
  if (input.reason.trim().length > 500) return false;
  if (input.reference.trim().length > 200) return false;
  return input.kind !== "compensation" || input.reference.trim().length > 0;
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
