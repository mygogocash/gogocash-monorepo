import mongoose from 'mongoose';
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
 * MongoDB twin of `cutMoneyToMinor`: scale to satang, settle float noise at six
 * places (the JS six-place guard), cut toward zero. A `$sum` of these is a
 * whole number of satang, so a total of many lines carries no binary dust.
 *
 * Unlike the JS rule, which cuts on the amount's decimal digits (#5322), this
 * still scales with a binary multiply, so the two agree only while one line is
 * below about 68 million; a single order line is far below that.
 */
export function cutMoneyToMinorExpression(
  amountExpr: unknown,
): Record<string, unknown> {
  return mongoose.trusted({
    $trunc: { $round: [{ $multiply: [amountExpr, 100] }, 6] },
  });
}

/**
 * MongoDB twin of `cutMoney2`: the cut satang (`cutMoneyToMinorExpression`),
 * scaled back.
 */
export function cutMoney2Expression(
  amountExpr: unknown,
): Record<string, unknown> {
  return mongoose.trusted({
    $divide: [cutMoneyToMinorExpression(amountExpr), 100],
  });
}
