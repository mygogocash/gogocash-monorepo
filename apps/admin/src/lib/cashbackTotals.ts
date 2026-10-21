import { formatCutAmount } from "@/lib/currencyFormat";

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
  // #3106: cut, never rounded.
  return `${formatCutAmount(net)} THB`;
}

export interface McbWalletDetail {
  totalMyCashbackTHB?: number | null;
  availableTHB?: number | null;
  withdrawnTHB?: number | null;
  pendingTHB?: number | null;
  myCashbackAccountUnlinked?: true;
  myCashbackUserUnlinked?: true;
}

export interface McbWalletState {
  detail?: McbWalletDetail | null;
  isPending?: boolean;
  isError?: boolean;
}

export interface McbWalletDisplay {
  /** The headline figure or, when there is no honest figure, why not. */
  headline: string;
  /** True only when `headline` is a THB amount, so a caption can be shown. */
  hasAmount: boolean;
  /**
   * What the headline MEANS. Sign-aware: a negative available balance is
   * reachable and documented — a contested pre-#810 row is deducted in full
   * from every linked member — and captioning that "left" would state the
   * member has funds to draw when the ledger says the opposite.
   */
  caption: string;
  /** Rows for the tile, in reading order. Empty when nothing may be shown. */
  breakdown: { label: string; value: string }[];
}

/**
 * The MyCashback Wallet tile: total held, what was paid out, what is on hold,
 * and what is left — all four visible without opening anything.
 *
 * The tile used to publish `availableTHB` alone, and an operator could not tell
 * a spent balance from a held one. On the row that prompted this, a member's
 * tile fell from 565.09 to 165.09 the moment a withdrawal was requested: no
 * money had moved, but the only number on screen had, and support read it as a
 * payout already sent. `available` is `total - withdrawn - pending`, so all
 * three parts belong on the tile for the headline to be accountable.
 *
 * The headline stays the SERVER's `availableTHB` and is never re-derived from
 * the rounded rows: it is the same figure the payout cap and the customer app
 * read, and a tile that quietly disagreed with them would be worse than a tile
 * whose columns are off by a satang. Each of the four figures is rounded on its
 * own, so an operator adding the rows can land 0.01 away from the headline when
 * the underlying values carry more than two decimals.
 *
 * "Withdrawn" and "on hold" are kept apart deliberately. Collapsing them into
 * one "withdrawn" line would have described this member's 400.00 THB hold as
 * money that had left, which is the misread this replaces — and the Finance tab
 * already separates "Requested Withdraw" from "Total Withdrawn" on the same
 * record.
 *
 * NEVER FALLS BACK TO ZERO, for the reason `ggcWithdrawableDisplay` documents
 * above: this is a figure an operator reads before releasing a payout, and
 * "0.00 THB" asserts an empty wallet where the truth is that we did not get an
 * answer. The unlinked and unclaimed branches keep their own words and emit no
 * currency at all, because neither is a balance of zero.
 *
 * The three breakdown fields are additive and were released after the tile, so
 * each row appears only when its number actually arrived. An admin build
 * talking to an API that predates them shows exactly what it showed before
 * rather than three confident zeroes.
 */
export function mcbWalletDisplay(state: McbWalletState): McbWalletDisplay {
  const blank = (headline: string): McbWalletDisplay => ({
    headline,
    hasAmount: false,
    caption: "",
    breakdown: [],
  });

  if (state.isPending) return blank("…");
  if (state.isError) return blank("Unavailable");

  const detail = state.detail;
  if (detail?.myCashbackAccountUnlinked) return blank("Unclaimed");
  if (detail?.myCashbackUserUnlinked) return blank("Not linked");

  const available = detail?.availableTHB;
  if (typeof available !== "number" || !Number.isFinite(available)) {
    return blank("Unavailable");
  }

  const row = (label: string, amount: number | null | undefined) =>
    typeof amount === "number" && Number.isFinite(amount)
      ? [{ label, value: `${formatCutAmount(amount)} THB` }]
      : [];

  return {
    // Kept alone in its own node: the amount is the tile's headline, and the
    // caption that names it lives beside it rather than inside it.
    // #3106: every figure on the tile is cut, never rounded.
    headline: `${formatCutAmount(available)} THB`,
    hasAmount: true,
    caption: available < 0 ? "over-drawn" : "left to withdraw",
    breakdown: [
      ...row("Total", detail?.totalMyCashbackTHB),
      ...row("Withdrawn (paid)", detail?.withdrawnTHB),
      ...row("On hold (pending)", detail?.pendingTHB),
    ],
  };
}
