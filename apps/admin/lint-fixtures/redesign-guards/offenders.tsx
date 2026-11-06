/**
 * Deliberately wrong. Each line breaks one redesign guard, so
 * `redesignGuardsContract.test.ts` can assert the gate names each rule.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
import { cutMoney2, cutMoneyToMinor } from "@gogocash/contracts";

type Row = {
  amount: number;
  fee: number;
  totalFees: number;
  payout: number;
  cashback: number;
  currency: string;
  createdAt: Date;
  opened: Date;
};

const MONEY_OPTIONS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };

/** Kept under a name that is not money: only its `.format(...)` says money. */
const TWO_DP = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

/** Intl's default decimals: rounds at the third decimal and does not pad. */
const PLAIN = new Intl.NumberFormat("de-DE");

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
    namedFormatter: `${TWO_DP.format(row.payout)} ${row.currency}`,
    defaultDecimals: `${row.cashback.toLocaleString("en-US")} THB`,
    inlineDefaultDecimals: new Intl.NumberFormat("en-GB").format(row.payout),
    namedDefaultDecimals: PLAIN.format(row.cashback),
    satangAsBaht: cutMoneyToMinor(row.amount).toFixed(2),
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
export function viewerZoneDates(row: Row, isBangkok: boolean) {
  return [
    row.createdAt.toLocaleDateString("en-GB"),
    row.createdAt.toLocaleString("en-GB"),
    new Intl.DateTimeFormat("en-GB", { day: "2-digit" }).format(row.createdAt),
    new Date(row.createdAt).toLocaleString("en-GB"),
    row.opened.toLocaleString("en-GB", { day: "2-digit" }),
    row.createdAt.toLocaleTimeString("en-GB", {
      timeZone: isBangkok ? "Asia/Bangkok" : undefined,
    }),
  ];
}

export function hatchInAString(row: Row) {
  const note =
    "// guard-ok: money-to-fixed a hatch inside a string hides nothing";
  return `${note} ${row.amount.toFixed(3)}`;
}

/** Raw motion: durations and curves that are not the kit's tokens. */
export function RawMotion({ open }: { open: boolean }) {
  return (
    <div className="transition-transform duration-200 ease-out">
      <span
        className={open ? "hover:duration-[250ms]" : "motion-safe:ease-in-out"}
      />
      <span className="duration-(--panel-speed) ease-[cubic-bezier(0.4,0,0.2,1)]" />
      <span className="[transition-duration:300ms]" />
      <ul className="*:duration-200 **:ease-out">
        <li className="group-has-[[aria-expanded=true]]:ease-in has-[[data-open]]:duration-300" />
      </ul>
    </div>
  );
}
