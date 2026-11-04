import { cutMoney2 } from "@gogocash/contracts";

import { normalizeCheckWithdrawResponse } from "@mobile/api/walletTypes";

/**
 * #3107 D3-B (founder decision: an "amount still owed" shows when a partner
 * take-back is bigger than the next cashback, and the member is never asked
 * for cash back). Word for word for `tc()`; `{amount}` is filled after the
 * lookup.
 */
export const AMOUNT_STILL_OWED_NOTICE =
  "Amount still owed: {amount}. It comes off your next cashback. You do not need to do anything.";

/**
 * The THB amount still owed that `POST /withdraw/check` sends, cut to 2
 * decimals, or null for no notice: an older server, nothing owed, below one
 * satang, or a payload that is not a wallet answer.
 */
export function amountStillOwedFrom(wallet: unknown): number | null {
  const owed = normalizeCheckWithdrawResponse(wallet)?.amountStillOwedTHB;
  if (typeof owed !== "number" || !Number.isFinite(owed)) return null;
  const cut = cutMoney2(owed);
  return cut > 0 ? cut : null;
}

/** "฿1,234.50": the wallet's THB format, cut to 2 decimals, never rounded. */
export function formatAmountStillOwed(amountTHB: number): string {
  return `฿${cutMoney2(amountTHB).toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  })}`;
}
