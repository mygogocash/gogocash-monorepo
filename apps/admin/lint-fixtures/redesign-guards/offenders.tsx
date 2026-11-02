/**
 * Deliberately wrong. Each line breaks one redesign guard, so
 * `redesignGuardsContract.test.ts` can assert the gate names each rule.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
type Row = { amount: number; fee: number; createdAt: Date };

export function roundedMoney(row: Row) {
  return {
    shown: row.amount.toFixed(2),
    satang: Math.round(row.fee * 100),
    grouped: new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(row.amount),
  };
}

export function viewerZoneDates(row: Row) {
  return [
    row.createdAt.toLocaleDateString("en-GB"),
    row.createdAt.toLocaleString("en-GB"),
    new Intl.DateTimeFormat("en-GB", { day: "2-digit" }).format(row.createdAt),
  ];
}
