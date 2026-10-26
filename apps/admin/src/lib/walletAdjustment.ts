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
 * #3114: the partners a compensation's order can come from. The values are the
 * API's (compensation-order.ts); the labels are what the admin reads.
 */
export const COMPENSATION_PARTNERS = [
  "involve",
  "accesstrade",
  "optimise",
] as const;
export type CompensationPartner = (typeof COMPENSATION_PARTNERS)[number];

export const COMPENSATION_PARTNER_LABELS: Record<CompensationPartner, string> =
  {
    involve: "Involve Asia",
    accesstrade: "AccessTrade",
    optimise: "Optimise",
  };

export function isCompensationPartner(
  value: unknown,
): value is CompensationPartner {
  return (
    typeof value === "string" &&
    (COMPENSATION_PARTNERS as readonly string[]).includes(value)
  );
}

/**
 * #3114: the order number as the API folds it. Mirrors `normalizeClaimOrderNumber`
 * and `looksLikeMerchantOrderId` in the API (offer/missing-order-tracked-order.ts
 * and quest-task-engine/merchant-order-claim.ts): NFKC, trimmed, 4 to 64
 * characters of letters, digits and `._/-`, at least one digit, and not a date.
 * Returns the folded value (not upper-cased; the API keys it upper case), or null.
 */
export function normalizeCompensationOrderNumber(value: string): string | null {
  const token = value.normalize("NFKC").trim();
  if (token.length < 4 || token.length > 64) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(token)) return null;
  if (!/\d/.test(token)) return null;
  return /^\d{4}-\d{2}-\d{2}/.test(token) ? null : token;
}

/**
 * #3114: the partner's shop offer ID as a whole number of 1 or more, or null.
 */
export function parseCompensationShopOfferId(value: string): number | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * #3483: "Add extra cashback" writes the one reward record, so it needs a
 * type, a free-text reason and at most 2 decimals (the Create Reward money
 * rule). #3114: a compensation also names its order (partner, shop offer ID,
 * order number); its reference is optional free text.
 */
export function isValidRewardCredit(input: {
  amount: string;
  kind: RewardCreditKind | "";
  reason: string;
  reference: string;
  partner?: string;
  shopOfferId?: string;
  orderNumber?: string;
}): boolean {
  if (!isValidCashbackAddition(input.amount, input.reason)) return false;
  if (!/^\d+(\.\d{1,2})?$/.test(input.amount.trim())) return false;
  if (!input.kind) return false;
  if (input.reason.trim().length > 500) return false;
  if (input.reference.trim().length > 200) return false;
  if (input.kind !== "compensation") return true;
  return (
    isCompensationPartner(input.partner) &&
    parseCompensationShopOfferId(input.shopOfferId ?? "") !== null &&
    normalizeCompensationOrderNumber(input.orderNumber ?? "") !== null
  );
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
