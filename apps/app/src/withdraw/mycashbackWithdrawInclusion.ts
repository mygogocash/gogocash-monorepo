/**
 * #1159 — client-side MyCashback inclusion math for the withdraw form.
 * Server still owns account ids and books the companion only when
 * `include_mycashback: true` is sent.
 *
 * Earn-to-unlock (2026-07-30): when the toggle is on, inclusion must also
 * pass the shared B3 / 1A / fee gate from `@gogocash/contracts`.
 */

import { evaluateMyCashbackWithdrawGate } from "@gogocash/contracts";

export {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB,
  MCB_WITHDRAW_MIN_MCB_INCLUDED_THB,
  evaluateMyCashbackWithdrawGate,
} from "@gogocash/contracts";

export type ResolveMyCashbackInclusionInput = {
  gogocashWithdrawAmount: number;
  availableMyCashbackTHB: number | null | undefined;
  includeMyCashback: boolean;
  /** Withdrawable GGC THB from POST /withdraw/check. */
  availableGgcThb: number | null | undefined;
  /** FeeRate / preview final fee on the GGC leg. */
  ggcWithdrawFeeThb: number | null | undefined;
};

/**
 * Cap MCB inclusion at min(GGC withdraw amount, available MCB) and enforce
 * earn-to-unlock floors. Returns 0 when the toggle is off or the gate fails
 * (caller must keep `include_mycashback` false when this is 0).
 */
export function resolveMyCashbackInclusionAmount(
  gogocashWithdrawAmount: number,
  availableMyCashbackTHB: number | null | undefined,
  includeMyCashback: boolean,
  availableGgcThb?: number | null,
  ggcWithdrawFeeThb?: number | null,
): number {
  if (!includeMyCashback) return 0;

  const gate = evaluateMyCashbackWithdrawGate({
    includeMyCashback: true,
    currency: "THB",
    availableGgcThb: Number(availableGgcThb ?? 0),
    ggcWithdrawAmountThb: Number(gogocashWithdrawAmount),
    availableMcbThb: Number(availableMyCashbackTHB ?? 0),
    ggcWithdrawFeeThb: Number(ggcWithdrawFeeThb ?? 0),
  });

  return gate.ok ? gate.includedMcbThb : 0;
}

/**
 * Human-readable gate failure for the withdraw form, or null when inclusion
 * is allowed / toggle is off.
 */
export function resolveMyCashbackInclusionBlocker(
  input: ResolveMyCashbackInclusionInput,
): string | null {
  if (!input.includeMyCashback) return null;
  const gate = evaluateMyCashbackWithdrawGate({
    includeMyCashback: true,
    currency: "THB",
    availableGgcThb: Number(input.availableGgcThb ?? 0),
    ggcWithdrawAmountThb: Number(input.gogocashWithdrawAmount),
    availableMcbThb: Number(input.availableMyCashbackTHB ?? 0),
    ggcWithdrawFeeThb: Number(input.ggcWithdrawFeeThb ?? 0),
  });
  return gate.ok ? null : gate.message;
}

/**
 * Fee preview `you_will_receive` is GGC-only. When MCB is on, add the included
 * MCB amount (no separate MCB fee — matches product examples on #1159).
 */
export function resolveWithdrawReceiveTotalTHB(
  gogocashYouWillReceive: number,
  myCashbackIncludedTHB: number,
): number {
  const ggc =
    Number.isFinite(gogocashYouWillReceive) && gogocashYouWillReceive > 0
      ? gogocashYouWillReceive
      : 0;
  const mcb =
    Number.isFinite(myCashbackIncludedTHB) && myCashbackIncludedTHB > 0
      ? myCashbackIncludedTHB
      : 0;
  return ggc + mcb;
}
