/**
 * Fixture for the money-arithmetic gate, `scripts/lint-money-arithmetic.mjs`.
 * Not imported by the app. `scripts/lint-money-arithmetic.test.mjs` runs the
 * gate on this file with `--no-baseline` and expects it to fail.
 */
export function badSum(rows: { amount: number }[]): number {
  return rows.reduce((sum, row) => sum + row.amount, 0);
}
