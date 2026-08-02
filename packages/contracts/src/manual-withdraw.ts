/** Canonical customer/admin/API contract for MiniPay manual payout tokens. */
export const MANUAL_WITHDRAW_CURRENCIES = ["USDT", "USDC", "cUSD"] as const;

export type ManualWithdrawCurrency =
  (typeof MANUAL_WITHDRAW_CURRENCIES)[number];

export function normalizeManualWithdrawCurrency(
  value: unknown,
): ManualWithdrawCurrency | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === "USDT" || normalized === "USDC") return normalized;
  return normalized === "CUSD" ? "cUSD" : null;
}

export function isManualWithdrawCurrency(
  value: unknown,
): value is ManualWithdrawCurrency {
  return (
    typeof value === "string" &&
    MANUAL_WITHDRAW_CURRENCIES.includes(value as ManualWithdrawCurrency)
  );
}
