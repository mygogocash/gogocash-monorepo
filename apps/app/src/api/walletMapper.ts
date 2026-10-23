import { cutMoney2 } from "@gogocash/contracts";
import type { CheckWithdrawResponse } from "@mobile/api/walletTypes";
import { isListCheckResponse } from "@mobile/api/walletTransactions";

// Matches the wallet summary fixture's metric rows (label/hint/currency are
// design copy; only amounts go live).
/**
 * #1347 — stable identity for a wallet summary row.
 *
 * The metrics used to be wired by ARRAY INDEX (`index === 0` -> total
 * accumulated, `index === 1` -> withdrawable, ...) with a label regex only as a
 * fallback. That made the row order load-bearing on a money surface: inserting
 * Pending above Total Accumulated would have kept index 0 pointing at the
 * lifetime figure while the row now read "Pending" — real money under the wrong
 * label. Rows are keyed now, so order is presentation only.
 */
export type WalletMetricId =
  | "gogocashWithdrawable"
  | "myCashback"
  | "pending"
  | "rejected"
  | "totalEarned"
  | "totalWithdrawn"
  // The rest of the withdrawable balance (2026-10-24): Total earned −
  // withdrawn − fees − in progress + adjustments = withdrawable.
  | "withdrawalFees"
  | "withdrawalsInProgress"
  | "walletAdjustments";

export type WalletMetricView = {
  amount: string;
  /**
   * The same figure as `amount`, unformatted. #1226 — the Withdraw CTA must
   * decide on a number, never on the display string: `amount` is locale
   * formatted (grouping separators, Thai digits), so `amount !== "0.00"` is not
   * a balance test. Absent on the fixture literals, which carry no live money.
   *
   * Signed for `walletAdjustments` only (a net debit is negative); its `amount`
   * is the magnitude, and the screen draws the sign.
   */
  amountTHB?: number;
  currency: string;
  hint: string;
  label: string;
  metricId?: WalletMetricId;
  primary: boolean;
};

type WalletMetricFixture = ReadonlyArray<
  Omit<WalletMetricView, "amount"> & { amount: string }
>;

export type WalletMetricExtras = {
  /**
   * Approved conversion cashback in THB (from list-check
   * `totalsByStatusAndCurrency` where status === "approved"). Same figure as
   * admin "GoGoCash Wallet". Not withdrawable net — that is `netAmountTHB`.
   */
  approvedAmountTHB?: number;
  /** Pending earning cashback converted to THB (from list-check). */
  pendingAmountTHB?: number;
  /**
   * #1347 — rejected/failed/cancelled conversion cashback in THB. Derived from
   * the SAME `totalsByStatusAndCurrency` rows as approved and pending, so it is
   * measured money rather than an inferred remainder.
   */
  rejectedAmountTHB?: number;
  /** Approved/paid withdrawals converted to THB (from list-check). */
  withdrawnAmountTHB?: number;
  /** #1158 — linked MyCashback withdrawable THB (POST /withdraw/check-my-cashback). */
  myCashbackWithdrawableTHB?: number;
  /**
   * Fees on settled GoGoCash withdrawals in THB (list-check
   * `withdrawFeeSumThbApproved`). "Withdrawn" is net of them, the balance is
   * not: without this row the fee came off the balance and showed nowhere.
   */
  withdrawalFeesAmountTHB?: number;
  /** Withdrawals requested and not yet sent, at gross (list-check `withdrawSumThbInProgress`). */
  withdrawalsInProgressAmountTHB?: number;
  /** Net admin credits minus debits in THB, signed (list-check `walletAdjustmentSumThb`). */
  walletAdjustmentAmountTHB?: number;
};

/** #3106: money is shown cut to 2 decimals, never rounded up. */
function formatThb(amount: number): string {
  const safe = Number.isFinite(amount) && amount > 0 ? cutMoney2(amount) : 0;
  return safe.toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/**
 * One amount from a list-check summary object (`{ netAmount, count }` and
 * friends). A summary an older API does not send, or anything that is not a
 * plain object, reads 0.
 */
function summaryAmount(summary: unknown, key: string): number {
  return summary != null &&
    typeof summary === "object" &&
    !Array.isArray(summary)
    ? num((summary as Record<string, unknown>)[key])
    : 0;
}

/**
 * `paid` is the same settled state as `approved` — legacy rows written before
 * the server-side fold still carry it. The API now canonicalises these buckets,
 * so this is defence in depth: without it a `paid` row is dropped from BOTH
 * accumulators and its money disappears from the wallet summary entirely,
 * while the transaction list still renders the row as "Success".
 */
function isApprovedConversionStatus(status: string): boolean {
  // Trim as well as lowercase, mirroring the API canonicaliser. Without it a
  // padded "  PAID  " misses this check AND is not caught by the rejected list
  // below, so it lands in the PENDING accumulator — settled money reported as
  // still-pending in the wallet summary.
  const s = status.trim().toLowerCase();
  return s === "approved" || s === "paid";
}

/**
 * #1347 — the statuses `isPendingConversionStatus` deliberately excludes. Same
 * vocabulary, single source, so the two can never disagree about a status.
 */
function isRejectedConversionStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "rejected" || s === "failed" || s === "cancelled";
}

/**
 * #1874 leftover — `quarantined` is an app-owned hold, not a store-pending
 * earning. Pending cashback means "can still become withdrawable." These rows
 * cannot. They share the Failed / rejected summary bucket so the money does
 * not vanish from both accumulators the way a missed `paid` once did.
 */
function isQuarantinedConversionStatus(status: string): boolean {
  return status.trim().toLowerCase() === "quarantined";
}

/** Same vocabulary as wallet tx rows — pending = not success and not failed. */
function isPendingConversionStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  if (isApprovedConversionStatus(s)) return false;
  if (isRejectedConversionStatus(s)) return false;
  if (isQuarantinedConversionStatus(s)) return false;
  return true;
}

/**
 * Pull Pending Cashback (earn) + Withdrawn totals in THB from
 * POST /withdraw/list-check aggregates. FX is already applied server-side.
 */
export function resolveWalletListCheckMetricExtras(
  payload: unknown,
): WalletMetricExtras {
  if (!isListCheckResponse(payload)) return {};

  const rows = Array.isArray(payload.totalsByStatusAndCurrency)
    ? payload.totalsByStatusAndCurrency
    : [];

  let pendingAmountTHB = 0;
  let approvedAmountTHB = 0;
  let rejectedAmountTHB = 0;
  for (const row of rows) {
    if (row == null || typeof row !== "object" || Array.isArray(row)) continue;
    const status = typeof row.status === "string" ? row.status : "";
    if (isApprovedConversionStatus(status)) {
      approvedAmountTHB += num(row.totalTHB);
      continue;
    }
    if (
      isRejectedConversionStatus(status) ||
      isQuarantinedConversionStatus(status)
    ) {
      rejectedAmountTHB += num(row.totalTHB);
      continue;
    }
    if (!isPendingConversionStatus(status)) continue;
    pendingAmountTHB += num(row.totalTHB);
  }

  const withdrawn = payload.withdrawSumThbApproved;
  const withdrawnAmountTHB =
    withdrawn != null &&
    typeof withdrawn === "object" &&
    !Array.isArray(withdrawn)
      ? num((withdrawn as { netAmount?: unknown }).netAmount)
      : 0;

  // Always publish approvedAmountTHB once list-check is present — including 0
  // when there are no status rows. Omitting the key used to trigger a
  // Total Accumulated → netAmountTHB fallback (#1196 flicker). The three
  // balance figures follow the same rule: an older API without them reads 0.
  return {
    approvedAmountTHB,
    pendingAmountTHB,
    rejectedAmountTHB,
    walletAdjustmentAmountTHB: summaryAmount(
      payload.walletAdjustmentSumThb,
      "netAmount",
    ),
    withdrawalFeesAmountTHB: summaryAmount(
      payload.withdrawFeeSumThbApproved,
      "feeAmount",
    ),
    withdrawalsInProgressAmountTHB: summaryAmount(
      payload.withdrawSumThbInProgress,
      "grossAmount",
    ),
    withdrawnAmountTHB,
  };
}

/**
 * Money rule: in live mode every amount is backend-derived or zero — fixture
 * demo numbers must never render as a real balance.
 *
 * #1158 order:
 * 1. Total Accumulated → list-check approved `totalTHB` (0 until list-check
 *    extras are supplied — never fall back to withdrawable netAmountTHB)
 * 2. Withdrawable — GoGoCash → `/withdraw/check` `netAmountTHB`
 * 3. Withdrawable — MyCashback → extras.myCashbackWithdrawableTHB
 * 4. Already Withdrawn → list-check `withdrawSumThbApproved.netAmount`
 * 5. Withdrawal fees / in progress / adjustments → list-check
 *    `withdrawFeeSumThbApproved`, `withdrawSumThbInProgress`,
 *    `walletAdjustmentSumThb` (0 until list-check extras are supplied)
 *
 * Callers in backend mode must hold the summary shell until list-check is
 * ready (see `isWalletSummaryShellBlocking`) so users never see a flicker
 * between withdrawable-net and approved-lifetime figures (#1196).
 */
export function mapCheckWithdrawToWalletMetrics(
  response: CheckWithdrawResponse,
  fixtureMetrics: WalletMetricFixture,
  extras: WalletMetricExtras = {},
): WalletMetricView[] {
  const withdrawn = extras.withdrawnAmountTHB ?? 0;
  const totalAccumulated =
    extras.approvedAmountTHB !== undefined ? extras.approvedAmountTHB : 0;
  const gogocashWithdrawable = response.netAmountTHB;
  const myCashbackWithdrawable =
    extras.myCashbackWithdrawableTHB != null &&
    Number.isFinite(extras.myCashbackWithdrawableTHB) &&
    extras.myCashbackWithdrawableTHB > 0
      ? extras.myCashbackWithdrawableTHB
      : 0;

  // #1347 — keyed, not positional. `metricId` is required for live wiring; a
  // row without one resolves to 0 rather than silently inheriting whatever the
  // old index branch would have handed it.
  const byId: Record<WalletMetricId, number> = {
    gogocashWithdrawable,
    myCashback: myCashbackWithdrawable,
    pending: extras.pendingAmountTHB ?? 0,
    rejected: extras.rejectedAmountTHB ?? 0,
    totalEarned: totalAccumulated,
    totalWithdrawn: withdrawn,
    walletAdjustments: extras.walletAdjustmentAmountTHB ?? 0,
    withdrawalFees: extras.withdrawalFeesAmountTHB ?? 0,
    withdrawalsInProgress: extras.withdrawalsInProgressAmountTHB ?? 0,
  };

  return fixtureMetrics.map((metric) => {
    const amountTHB = metric.metricId ? byId[metric.metricId] : 0;

    return {
      // An adjustment can be a net debit: show its size, and let `amountTHB`
      // carry the sign. Every other row is never negative on screen.
      amount: formatThb(
        metric.metricId === "walletAdjustments" ? Math.abs(amountTHB) : amountTHB,
      ),
      amountTHB,
      currency: metric.currency,
      hint: metric.hint,
      label: metric.label,
      metricId: metric.metricId,
      primary: metric.primary,
    };
  });
}
