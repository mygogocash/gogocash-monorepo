import {
  isSettledWithdrawStatus,
  isUnsentReservedWithdrawStatus,
} from './withdraw-status';

/**
 * The pieces of the GoGoCash balance the member's wallet did not show.
 *
 * `checkWithdraw` (`netAmountTHB`, "Withdrawable") deducts the GROSS
 * `amount_total` of every reserved GoGoCash withdrawal and applies every wallet
 * adjustment. `listCheckWithdrawNew` reported approved cashback ("Total
 * earned") and the NET `amount_net` of settled withdrawals ("Withdrawn"), so
 * the withdrawal fee, any withdrawal still in progress and any admin credit or
 * debit came off the balance without appearing anywhere (production,
 * 2026-10-24: earned 406.36 − withdrawn 80 ≠ withdrawable 306.36; the missing
 * 20 was the fee). These helpers let list-check report those figures over the
 * same rows the balance gate deducts, so that
 *
 *   approved − withdrawn net − fees settled − in progress gross + adjustments
 *     = withdrawable (before its clamp at 0).
 */

/**
 * True for a withdrawal charged to the GoGoCash balance: `mycashback_id` is a
 * literal empty array. This is the `{ mycashback_id: [] }` predicate
 * `checkWithdraw` queries with, which matches neither a MyCashback companion
 * (ids present; it settles against the MyCashback balance) nor a row with no
 * `mycashback_id` at all.
 */
export function isGoGoCashBalanceWithdrawal(row: {
  mycashback_id?: unknown;
}): boolean {
  return Array.isArray(row?.mycashback_id) && row.mycashback_id.length === 0;
}

/**
 * One wallet adjustment as a signed amount: a credit adds, a debit subtracts,
 * anything else (or a non-positive or non-finite amount) counts 0. The
 * currency defaults to USD, the schema default. The one rule for both the
 * balance gate and the wallet summary, so they cannot disagree.
 */
export function signedWalletAdjustment(adjustment: {
  type?: unknown;
  amount?: unknown;
  currency?: unknown;
}): { amount: number; currency: string } {
  const amount = Number(adjustment.amount ?? 0);
  const sign =
    adjustment.type === 'credit' ? 1 : adjustment.type === 'debit' ? -1 : 0;
  return {
    amount: Number.isFinite(amount) && amount > 0 ? sign * amount : 0,
    currency: String(adjustment.currency || 'USD').toUpperCase(),
  };
}

export type WithdrawLedgerSums = Record<
  string,
  { amount: number; count: number }
>;

/**
 * Per-currency sums over the GoGoCash withdrawals the balance gate deducts:
 *
 * - `feesSettled`: settled rows (approved | paid | completed), each row's
 *   `amount_total − amount_net`. Paired with "Withdrawn" (`amount_net` of the
 *   same rows) this is the gross the gate deducted for them.
 * - `inProgress`: reserved rows not yet sent (pending | awaiting payout
 *   details), at their gross `amount_total` — what the gate holds back.
 *
 * Statuses are read with the same canonical predicates as the neighbouring
 * list-check sums. Currency keys are uppercased as those sums do, so the THB
 * conversion branches match them.
 */
export function groupWithdrawLedgerByCurrency(
  withdrawList: ReadonlyArray<{
    status?: unknown;
    currency?: unknown;
    amount_total?: unknown;
    amount_net?: unknown;
    mycashback_id?: unknown;
  }>,
): { feesSettled: WithdrawLedgerSums; inProgress: WithdrawLedgerSums } {
  const feesSettled: WithdrawLedgerSums = {};
  const inProgress: WithdrawLedgerSums = {};
  const add = (sums: WithdrawLedgerSums, currency: string, amount: number) => {
    if (!sums[currency]) sums[currency] = { amount: 0, count: 0 };
    sums[currency].amount += amount;
    sums[currency].count += 1;
  };
  for (const withdraw of withdrawList ?? []) {
    if (!withdraw || !isGoGoCashBalanceWithdrawal(withdraw)) continue;
    const currency = String(withdraw.currency || 'unknown').toUpperCase();
    const total = Number(withdraw.amount_total) || 0;
    const net = Number(withdraw.amount_net) || 0;
    if (isSettledWithdrawStatus(withdraw.status)) {
      add(feesSettled, currency, total - net);
    } else if (isUnsentReservedWithdrawStatus(withdraw.status)) {
      add(inProgress, currency, total);
    }
  }
  return { feesSettled, inProgress };
}
