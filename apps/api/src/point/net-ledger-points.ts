/** A Point ledger row, as far as a net total needs it. */
export type NetLedgerRow = { type?: unknown; point?: unknown };

/**
 * A member's net points from ledger rows: `add` rows count up, `remove` rows
 * count down, and anything else (or an amount that is not a finite number) is
 * skipped. It is shown as a balance, so it never goes below zero.
 */
export function sumNetLedgerPoints(rows: readonly NetLedgerRow[]): number {
  let total = 0;
  for (const row of rows) {
    if (typeof row.point !== 'number' || !Number.isFinite(row.point)) continue;
    if (row.type === 'add') total += row.point;
    else if (row.type === 'remove') total -= row.point;
  }
  return Math.max(0, total);
}
