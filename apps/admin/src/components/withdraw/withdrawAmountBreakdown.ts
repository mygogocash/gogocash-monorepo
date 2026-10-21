/**
 * Splits a withdrawal row into the four figures an operator reads before
 * releasing a payout: the GoGoCash leg, the MyCashback leg, the fee actually
 * charged, and what the member receives.
 *
 * Two traps this exists to close:
 * - `percent_fee` is written as 0 on every bank transfer (the real fee lives in
 *   `withdraw_fee_final`), so rendering the percentage made every bank transfer
 *   look like a zero-fee payout.
 * - The MyCashback leg is a SEPARATE withdraw row linked by
 *   `parent_withdraw_id`. It is attached to its parent as `mycashback_companion`
 *   so one table row can state the whole request.
 */

import { cutMoney2, cutMoneyToMinor, sumMoneyLines } from "@gogocash/contracts";

export type WithdrawAmountBreakdown = {
  ggc: number;
  /** `null` means "this request had no MyCashback leg" — render no MCB line. */
  mcb: number | null;
  fee: number;
  /** Bank / crypto transfer amount = GGC + MCB − fee (not the wallet deduction). */
  total: number;
  currency: string;
};

export type PendingTransferSum = {
  currency: string;
  amount: number;
};

export type WithdrawAmountBreakdownInput = {
  amount_total?: number;
  percent_fee?: number;
  withdraw_fee_final?: number;
  currency?: string;
  mycashback_companion?: { amount_total?: number } | null;
};

/**
 * The fee only: the charged fee keeps its 2dp arithmetic (#3106 scope). The
 * GGC and MCB legs and the transfer are cut, never rounded.
 */
function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function finiteOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * #3106 (founder approval 2026-10-21): the operator pastes `total` into the
 * bank app, so each leg is cut to 2 decimals (never rounded) and the transfer
 * is added up in whole satang, matching the amounts shown everywhere else.
 * The API's `getWithdrawSummary`, `bankTransferPayoutAmount` and the SLA
 * reminder compute the same amount.
 */
export function resolveWithdrawAmountBreakdown(
  row: WithdrawAmountBreakdownInput,
): WithdrawAmountBreakdown {
  const ggcMinor = cutMoneyToMinor(finiteOrZero(row.amount_total));

  const companionMinor = row.mycashback_companion
    ? cutMoneyToMinor(finiteOrZero(row.mycashback_companion.amount_total))
    : 0;
  const mcbMinor = companionMinor > 0 ? companionMinor : 0;

  // `withdraw_fee_final` is the money actually deducted and always wins when
  // present; the percentage is only a fallback for crypto rows that predate it.
  const fee = Number.isFinite(Number(row.withdraw_fee_final))
    ? round2(Number(row.withdraw_fee_final))
    : round2(
        (round2(finiteOrZero(row.amount_total)) *
          finiteOrZero(row.percent_fee)) /
          100,
      );

  const totalMinor = Math.max(0, ggcMinor + mcbMinor - cutMoneyToMinor(fee));

  return {
    ggc: ggcMinor / 100,
    mcb: mcbMinor > 0 ? mcbMinor / 100 : null,
    fee,
    total: totalMinor / 100,
    currency: row.currency || "",
  };
}

/**
 * Bare 2dp amount for a banking-app paste, cut and never rounded (#3106).
 * Grouped display (`2,272.23`) fails in most mobile-banking amount fields.
 */
export function formatWithdrawTransferCopyAmount(total: number): string {
  return cutMoney2(total).toFixed(2);
}

/**
 * Sums the bank-transfer amounts for pending rows, grouped by currency.
 * Operators use this to know how much cash to send before clearing the queue.
 */
export function sumPendingTransfersByCurrency(
  rows: readonly WithdrawAmountBreakdownInput[],
): PendingTransferSum[] {
  const byCurrency = new Map<string, number>();
  for (const row of rows) {
    const { total, currency } = resolveWithdrawAmountBreakdown(row);
    const code = (currency || "").trim().toUpperCase() || "UNKNOWN";
    // #3106: the sum of the cut transfer amounts, never rounded.
    byCurrency.set(code, sumMoneyLines([byCurrency.get(code) ?? 0, total]));
  }
  return [...byCurrency.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
