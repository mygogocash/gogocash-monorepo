/**
 * MyCashback companion withdraw gate (earn-to-unlock).
 *
 * Runtime duplicate of `@gogocash/contracts` `mycashback-withdraw-gate`
 * (API cannot load contracts at runtime). Keep in lockstep via
 * `mycashback-withdraw-gate.contract-parity.spec.ts`.
 *
 * Product contract (founder-locked 2026-07-30):
 * - Unlock metric = currently available / withdrawable GGC (POST /withdraw/check)
 * - Toggle stays opt-in; server enforces when include_mycashback is true
 * - Pairing: MCB included ≤ GGC withdraw amount
 * - B3 floors when MCB on: available GGC ≥ 50, GGC withdraw ≥ 25, MCB ≥ 25 (THB)
 * - 1A: available GGC ≥ MCB included
 * - Fee: Admin FeeRate on GGC only; MCB fee = 0; block if GGC amount < fee
 * - THB only (MCB product is THB-denominated)
 */

export const MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB = 50;
export const MCB_WITHDRAW_MIN_GGC_AMOUNT_THB = 25;
export const MCB_WITHDRAW_MIN_MCB_INCLUDED_THB = 25;

export type MyCashbackWithdrawGateReason =
  | 'mcb_off'
  | 'currency_not_thb'
  | 'invalid_amount'
  | 'no_mcb_available'
  | 'available_ggc_below_floor'
  | 'ggc_withdraw_below_floor'
  | 'mcb_below_floor'
  | 'available_ggc_below_mcb'
  | 'ggc_cannot_cover_fee';

export type MyCashbackWithdrawGateInput = {
  includeMyCashback: boolean;
  currency: string | undefined;
  /** Withdrawable GGC THB from POST /withdraw/check (netAmountTHB). */
  availableGgcThb: number;
  /** GGC withdraw command amount (THB). */
  ggcWithdrawAmountThb: number;
  /** Linked available MCB THB. */
  availableMcbThb: number;
  /** Fee charged on the GGC leg (FeeRate / preview final_fee). */
  ggcWithdrawFeeThb: number;
};

export type MyCashbackWithdrawGateResult =
  | {
      ok: true;
      includedMcbThb: number;
      reason: 'mcb_off' | 'allowed';
    }
  | {
      ok: false;
      includedMcbThb: 0;
      reason: MyCashbackWithdrawGateReason;
      message: string;
    };

function isFiniteNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * Evaluate whether an opt-in MyCashback companion may be booked, and at what
 * THB amount. When the toggle is off, returns ok with included 0.
 */
export function evaluateMyCashbackWithdrawGate(
  input: MyCashbackWithdrawGateInput,
): MyCashbackWithdrawGateResult {
  if (!input.includeMyCashback) {
    return { ok: true, includedMcbThb: 0, reason: 'mcb_off' };
  }

  const currency = String(input.currency ?? '')
    .trim()
    .toUpperCase();
  if (currency !== 'THB') {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'currency_not_thb',
      message:
        'MyCashback withdraw is only available for THB withdrawals. Earn GoGoCash cashback in THB first.',
    };
  }

  const availableGgc = Number(input.availableGgcThb);
  const ggcWithdraw = Number(input.ggcWithdrawAmountThb);
  const availableMcb = Number(input.availableMcbThb);
  const fee = Number(input.ggcWithdrawFeeThb);

  if (
    !isFiniteNonNegative(availableGgc) ||
    !isFiniteNonNegative(ggcWithdraw) ||
    !isFiniteNonNegative(availableMcb) ||
    !isFiniteNonNegative(fee)
  ) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'invalid_amount',
      message: 'Invalid withdrawal amounts for MyCashback inclusion.',
    };
  }

  if (ggcWithdraw <= 0 || availableMcb <= 0) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'no_mcb_available',
      message:
        'MyCashback can only be included with a positive GoGoCash withdraw amount and available MyCashback balance.',
    };
  }

  if (availableGgc < MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'available_ggc_below_floor',
      message: `Earn at least ${MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB} THB available GoGoCash cashback before withdrawing MyCashback.`,
    };
  }

  if (ggcWithdraw < MCB_WITHDRAW_MIN_GGC_AMOUNT_THB) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'ggc_withdraw_below_floor',
      message: `When including MyCashback, withdraw at least ${MCB_WITHDRAW_MIN_GGC_AMOUNT_THB} THB from GoGoCash.`,
    };
  }

  if (ggcWithdraw < fee) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'ggc_cannot_cover_fee',
      message:
        'GoGoCash withdraw amount must cover the withdrawal fee when including MyCashback.',
    };
  }

  const paired = Math.min(ggcWithdraw, availableMcb);

  if (paired < MCB_WITHDRAW_MIN_MCB_INCLUDED_THB) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'mcb_below_floor',
      message: `When including MyCashback, include at least ${MCB_WITHDRAW_MIN_MCB_INCLUDED_THB} THB from MyCashback.`,
    };
  }

  // 1A — available GGC must cover the MCB amount being unlocked.
  if (availableGgc < paired) {
    return {
      ok: false,
      includedMcbThb: 0,
      reason: 'available_ggc_below_mcb',
      message:
        'Available GoGoCash cashback must be at least the MyCashback amount you include.',
    };
  }

  return { ok: true, includedMcbThb: paired, reason: 'allowed' };
}
