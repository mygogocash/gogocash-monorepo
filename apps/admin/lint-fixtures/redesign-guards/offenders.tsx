/**
 * Deliberately wrong. Each line breaks one redesign guard, so
 * `redesignGuardsContract.test.ts` can assert the gate names each rule.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
import { cutMoney2 } from "@gogocash/contracts";

type Row = { amount: number; fee: number; totalFees: number; createdAt: Date };

const MONEY_OPTIONS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };

export function roundedMoney(row: Row) {
  return {
    shown: row.amount.toFixed(2),
    satang: Math.round(row.fee * 100),
    grouped: new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(row.amount),
    currencyStyle: new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "THB",
    }).format(row.amount),
    optionsInAVariable: row.amount.toLocaleString("en-US", MONEY_OPTIONS),
    cutThenRounded: cutMoney2(row.amount).toFixed(0),
    pluralFees: row.totalFees.toFixed(2),
  };
}

/** A `/*` inside a string must not hide the code after it. */
export function Upload({ row }: { row: Row }) {
  return (
    <label>
      <input type="file" accept="image/*" />
      {row.amount.toFixed(1)}
    </label>
  );
}

/** One date per shape. This doc comment closes what `image/*` would open. */
export function viewerZoneDates(row: Row) {
  return [
    row.createdAt.toLocaleDateString("en-GB"),
    row.createdAt.toLocaleString("en-GB"),
    new Intl.DateTimeFormat("en-GB", { day: "2-digit" }).format(row.createdAt),
    new Date(row.createdAt).toLocaleString("en-GB"),
  ];
}

export function hatchInAString(row: Row) {
  const note =
    "// guard-ok: money-to-fixed a hatch inside a string hides nothing";
  return `${note} ${row.amount.toFixed(3)}`;
}
