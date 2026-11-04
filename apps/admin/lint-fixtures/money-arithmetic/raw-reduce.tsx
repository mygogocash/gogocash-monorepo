/**
 * Fixture for the money-arithmetic eslint selector. Not imported by the app.
 * The baseline-aware CI ratchet is `scripts/lint-money-arithmetic.mjs`;
 * this file only proves the AST selector fires on raw money reduces.
 */
export function badSum(rows: { amount: number }[]): number {
  return rows.reduce((sum, row) => sum + row.amount, 0);
}
