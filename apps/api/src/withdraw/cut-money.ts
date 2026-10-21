/**
 * #3106 — cut to 2 decimals, never round.
 *
 * The JS rule lives in `@gogocash/contracts` (`cutMoney2`), shared with the
 * customer app and admin. This file adds its MongoDB twin for the wallet
 * aggregation, so the balance a member reads and the balance the withdrawal
 * gate checks cut the same way. `cut-money.mongo.spec.ts` runs the expression
 * on a real MongoDB against the JS rule.
 */
export { cutMoney2, cutMoneyToMinor, sumMoneyLines } from '@gogocash/contracts';

/**
 * MongoDB twin of `cutMoney2`: scale to satang, settle float noise at six
 * places (the JS `toFixed(6)` guard), cut toward zero, scale back.
 */
export function cutMoney2Expression(
  amountExpr: unknown,
): Record<string, unknown> {
  return {
    $divide: [
      { $trunc: { $round: [{ $multiply: [amountExpr, 100] }, 6] } },
      100,
    ],
  };
}
