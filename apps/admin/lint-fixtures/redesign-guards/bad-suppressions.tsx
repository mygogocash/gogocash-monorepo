/**
 * Deliberately wrong `guard-ok:` comments. Each must fail the gate on its own,
 * and none may hide the finding below it.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
type Row = { amount: number; createdAt: Date };

export function badHatches(row: Row) {
  return [
    // guard-ok:
    row.amount.toFixed(2),
    // guard-ok: rounding-is-fine because it looks nicer here
    row.amount.toFixed(3),
    // guard-ok: money-to-fixed ok
    row.amount.toFixed(4),
    // guard-ok: viewer-zone-date this names the wrong rule for the line
    row.amount.toFixed(5),
  ];
}

export function unusedHatch(row: Row) {
  // guard-ok: money-math-round nothing on the next line rounds money
  return row.createdAt.getTime();
}
