/**
 * #1159 — client-side MyCashback inclusion math for the withdraw form.
 * Server still owns account ids and books the companion only when
 * `include_mycashback: true` is sent.
 */

/** Cap MCB inclusion at min(GGC withdraw amount, available MCB). */
export function resolveMyCashbackInclusionAmount(
  gogocashWithdrawAmount: number,
  availableMyCashbackTHB: number | null | undefined,
  includeMyCashback: boolean,
): number {
  if (!includeMyCashback) return 0;
  if (
    !Number.isFinite(gogocashWithdrawAmount) ||
    gogocashWithdrawAmount <= 0
  ) {
    return 0;
  }
  if (
    availableMyCashbackTHB == null ||
    !Number.isFinite(availableMyCashbackTHB) ||
    availableMyCashbackTHB <= 0
  ) {
    return 0;
  }
  return Math.min(gogocashWithdrawAmount, availableMyCashbackTHB);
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
