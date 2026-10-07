/**
 * #3106 / #3127 — cut to 2 decimals, never round.
 *
 * Canonical twin of `@gogocash/money` `cutMoney2`. Nest loads this CJS-local
 * copy so the wallet path does not depend on the ESM money package at
 * runtime; `cut-money.parity.spec.ts` locks the algorithms together.
 *
 * 97.87000000000012 → 97.87; 24.958 → 24.95. Float guard via toFixed(6).
 */
export function cutMoney2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(Number((value * 100).toFixed(6))) / 100;
}

/**
 * Mongo aggregation twin of {@link cutMoney2} for already-non-negative money
 * expressions (cashback nets). Tiny positive epsilon absorbs binary noise
 * before `$trunc` the same way toFixed(6) does in JS.
 */
export function cutMoney2Expression(
  amountExpr: unknown,
): Record<string, unknown> {
  return {
    $divide: [
      {
        $trunc: {
          $add: [{ $multiply: [amountExpr, 100] }, 1e-9],
        },
      },
      100,
    ],
  };
}
