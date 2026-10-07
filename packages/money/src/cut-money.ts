/**
 * #3106 / #3127 money rule: cut to 2 decimals, never round.
 *
 * Examples: 97.87000000000012 → 97.87; 24.958 → 24.95.
 *
 * Per order line the wallet runs payout × (1 − fee) → Max cap → cut. Totals
 * are sums of already-cut lines and are never cut again. Non-finite input
 * becomes 0 so a bad feed value cannot poison a balance sum.
 *
 * Float guard: scale through toFixed(6) before trunc so noise like 6.37×100
 * (636.999… / 637.000…) does not jump a satang.
 */
export function cutMoney2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(Number((value * 100).toFixed(6))) / 100;
}
