/**
 * Cashback total derivations for the user withdraw/finance view.
 *
 * Structural input types (kept decoupled from the full withdraw API type so the
 * math is unit-testable in isolation). The real `ResDataWithdrawsListByUser`
 * rows are assignable to these shapes.
 */
export interface ApprovedTotalRow {
  status: string;
  totalTHB?: number | null;
}

export interface WithdrawRow {
  status: string;
  amount_net?: number | null;
}

export interface CashbackTotalsInput {
  totalsByStatusAndCurrency?: readonly ApprovedTotalRow[] | null;
  withdrawList?: readonly WithdrawRow[] | null;
}

/**
 * Total earned cashback = GROSS lifetime approved conversion cashback.
 *
 * It used to add settled withdrawals on top, on the stated premise that the
 * approved bucket was "cashback currently held". That premise was false, and the
 * comment asserting it shipped in the same commit as the code: the API builds this
 * bucket from `buildUserConversionScopeFilter(user._id)` with NO exclusion of
 * already-withdrawn conversions and no later subtraction, so it is ALREADY
 * lifetime gross. Adding withdrawals therefore counted every GoGoCash-funded
 * payout twice — earn 100, withdraw 40, tile read 140. On the repo's own realistic
 * wallet fixture that was 8,304.14 against a true 4,296.57: a 93% overstatement.
 *
 * "Lifetime earned" is the right definition rather than "currently held" for three
 * reasons. The label says earned. The customer app already ships exactly this
 * definition under exactly this label — `walletMapper.ts` sets `totalEarned` to the
 * approved bucket alone — so matching it removes a live member-vs-operator
 * mismatch on the same number. And `knowledge/ledger/wallet-state.md` forbids
 * conflating the accumulated figure with the net one; that flicker was #1196.
 *
 * "Currently held" is a real and useful number, but it is the SIBLING tile's job
 * and it cannot be derived here: subtracting `amount_net` yields a third wrong
 * answer, because the real calculation subtracts `amount_total` across the whole
 * reserved set (pending included) and applies wallet adjustments. That figure only
 * comes from `checkWithdraw`.
 */
export function totalEarnedCashback(
  detail: CashbackTotalsInput | null | undefined,
): number {
  return (
    detail?.totalsByStatusAndCurrency?.find((row) => row.status === "approved")
      ?.totalTHB ?? 0
  );
}

export interface GgcWithdrawableState {
  netAmountTHB?: number | null;
  isPending?: boolean;
  isError?: boolean;
}

/**
 * Display string for the GoGoCash withdrawable tile.
 *
 * This tile used to render the gross approved bucket while being labelled as a
 * wallet balance, so it read as available funds while actually including
 * everything the member had ever withdrawn — 4,296.57 where the member's own app
 * showed 80.00 withdrawable. It now shows `netAmountTHB` from `checkWithdraw`,
 * which is the only figure that nets out reservations and applies wallet
 * adjustments.
 *
 * NEVER FALLS BACK TO ZERO. `checkWithdraw` throws 503
 * `MANUAL_CASHBACK_POLICY_UNRESOLVED` whenever any of the member's conversions is
 * a manual offer whose policy is still unverified — a per-member condition an
 * operator will hit in normal use. Rendering "0.00 THB" there would assert the
 * member has no withdrawable funds, which is a worse lie than the overstatement
 * this replaces: an operator could refuse a legitimate payout on it. An explicit
 * "Unavailable" is the honest answer, and matches the sibling MyCashback tile,
 * which already renders "Unclaimed" / "Not linked" rather than a misleading zero.
 */
export function ggcWithdrawableDisplay(state: GgcWithdrawableState): string {
  if (state.isPending) return "…";
  if (state.isError) return "Unavailable";
  const net = state.netAmountTHB;
  // A missing or non-finite value is indistinguishable from "we do not know", so
  // it is reported as unknown rather than coerced to a number.
  if (typeof net !== "number" || !Number.isFinite(net)) return "Unavailable";
  return `${net.toFixed(2)} THB`;
}
