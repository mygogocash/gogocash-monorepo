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

import {
  cutMoney2,
  cutMoneyToMicro,
  cutMoneyToMinor,
  normalizeManualWithdrawCurrency,
  sumMoneyLines,
} from "@gogocash/contracts";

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

const MICRO_PER_UNIT = 1_000_000;

const SIX_DECIMAL_DISPLAY = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

const SIX_DECIMAL_COPY = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
  useGrouping: false,
});

/**
 * #3106 owner call 3: USD and the $-pegged tokens (USDT, USDC, cUSD) are
 * withdrawn and paid in six decimals, like the API's withdraw lane, so their
 * rows are worked, shown and copied at six decimals, cut, never rounded.
 * Every other currency (THB, and a row with none) stays at 2 decimals.
 */
export function hasSixDecimals(currency: string | null | undefined): boolean {
  const code = (currency ?? "").trim().toUpperCase();
  return code === "USD" || normalizeManualWithdrawCurrency(code) !== null;
}

/** A six-decimal row: each leg, the fee and the transfer in whole micro-units, cut. */
function resolveSixDecimalBreakdown(
  row: WithdrawAmountBreakdownInput,
  currency: string,
): WithdrawAmountBreakdown {
  const ggcMicro = cutMoneyToMicro(finiteOrZero(row.amount_total));
  const companionMicro = row.mycashback_companion
    ? cutMoneyToMicro(finiteOrZero(row.mycashback_companion.amount_total))
    : 0;
  const mcbMicro = companionMicro > 0 ? companionMicro : 0;
  // Same precedence as the THB branch: the stored fee wins, the percentage is
  // the fallback for crypto rows that predate it.
  const feeMicro = Number.isFinite(Number(row.withdraw_fee_final))
    ? cutMoneyToMicro(Number(row.withdraw_fee_final))
    : cutMoneyToMicro(
        (finiteOrZero(row.amount_total) * finiteOrZero(row.percent_fee)) / 100,
      );
  const totalMicro = Math.max(0, ggcMicro + mcbMicro - feeMicro);
  return {
    ggc: ggcMicro / MICRO_PER_UNIT,
    mcb: mcbMicro > 0 ? mcbMicro / MICRO_PER_UNIT : null,
    fee: feeMicro / MICRO_PER_UNIT,
    total: totalMicro / MICRO_PER_UNIT,
    currency,
  };
}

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
 * bank app, so each THB leg is cut to 2 decimals (never rounded) and the
 * transfer is added up in whole satang, matching the amounts shown everywhere
 * else. For THB rows the API's `getWithdrawSummary`, `bankTransferPayoutAmount`
 * and the SLA reminder compute the same amount. A six-decimal row (owner call
 * 3) is not computed that way there yet (#3106 follow-up).
 */
export function resolveWithdrawAmountBreakdown(
  row: WithdrawAmountBreakdownInput,
): WithdrawAmountBreakdown {
  const sixDecimalCurrency = row.currency || "";
  if (hasSixDecimals(sixDecimalCurrency)) {
    return resolveSixDecimalBreakdown(row, sixDecimalCurrency);
  }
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
 * Bare amount for a banking-app or wallet paste, cut and never rounded
 * (#3106): 2 decimals, or 2 to 6 for a six-decimal row (owner call 3), never
 * with grouping commas. Grouped display (`2,272.23`) fails in most
 * mobile-banking amount fields.
 */
export function formatWithdrawTransferCopyAmount(
  total: number,
  currency?: string | null,
): string {
  if (!hasSixDecimals(currency)) return cutMoney2(total).toFixed(2);
  return SIX_DECIMAL_COPY.format(cutMoneyToMicro(total) / MICRO_PER_UNIT);
}

/**
 * An amount for display, cut and never rounded (#3106): 2 decimals with
 * grouping commas, like the admin's `formatPrice`, or 2 to 6 decimals for a
 * six-decimal row (owner call 3), so a USDC leg of 10.555 shows 10.555.
 */
export function formatWithdrawAmount(
  value: number,
  currency?: string | null,
): string {
  if (!hasSixDecimals(currency)) {
    return cutMoney2(value).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return SIX_DECIMAL_DISPLAY.format(cutMoneyToMicro(value) / MICRO_PER_UNIT);
}

/**
 * Adds amounts of one currency without binary dust (#3106): whole satang
 * (`sumMoneyLines`), or whole micro-units for a six-decimal currency.
 */
export function addWithdrawAmounts(
  values: readonly number[],
  currency?: string | null,
): number {
  if (!hasSixDecimals(currency)) return sumMoneyLines(values);
  let micro = 0;
  for (const value of values) micro += cutMoneyToMicro(value);
  return micro / MICRO_PER_UNIT;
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
    // #3106: the sum of the cut transfer amounts, never rounded, at the
    // currency's own precision.
    byCurrency.set(
      code,
      addWithdrawAmounts([byCurrency.get(code) ?? 0, total], code),
    );
  }
  return [...byCurrency.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
