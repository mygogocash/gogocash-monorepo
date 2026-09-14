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

/** Money is compared and summed at 2dp so binary drift never reaches a payout. */
function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function finiteOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveWithdrawAmountBreakdown(
  row: WithdrawAmountBreakdownInput,
): WithdrawAmountBreakdown {
  const ggc = round2(finiteOrZero(row.amount_total));

  const companionAmount = row.mycashback_companion
    ? round2(finiteOrZero(row.mycashback_companion.amount_total))
    : 0;
  const mcb = companionAmount > 0 ? companionAmount : null;

  // `withdraw_fee_final` is the money actually deducted and always wins when
  // present; the percentage is only a fallback for crypto rows that predate it.
  const fee = Number.isFinite(Number(row.withdraw_fee_final))
    ? round2(Number(row.withdraw_fee_final))
    : round2((ggc * finiteOrZero(row.percent_fee)) / 100);

  const total = Math.max(0, round2(ggc + (mcb ?? 0) - fee));

  return { ggc, mcb, fee, total, currency: row.currency || "" };
}

/**
 * Bare 2dp amount for a banking-app paste. Grouped display (`2,272.23`)
 * fails in most mobile-banking amount fields.
 */
export function formatWithdrawTransferCopyAmount(total: number): string {
  return round2(total).toFixed(2);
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
    byCurrency.set(code, round2((byCurrency.get(code) ?? 0) + total));
  }
  return [...byCurrency.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
