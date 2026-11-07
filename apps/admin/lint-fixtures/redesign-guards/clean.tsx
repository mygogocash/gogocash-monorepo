/**
 * The over-reach guard: every shape a redesign guard is most likely to catch by
 * mistake, used correctly. `redesignGuardsContract.test.ts` asserts the gate
 * says nothing about this file. A doc comment may quote `amount.toFixed(2)`.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
import { BANGKOK_TIMEZONE, cutMoney2 } from "@gogocash/contracts";

const BANGKOK = "Asia/Bangkok";

const BANGKOK_DAY = { timeZone: BANGKOK_TIMEZONE, day: "2-digit" } as const;

const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const SHARE = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 2,
});

/** Named for money, but a percent: the percent style is never money. */
const CASHBACK = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

/** Intl's default decimals are right for a count. */
const NUMBER = new Intl.NumberFormat("en-US");

type Row = {
  amount: number;
  rate: number;
  feePercent: number;
  priceInPoints: number;
  rewards: string[];
  createdAt: Date;
  payoutDate: Date;
};

export function cutMoney(row: Row) {
  return cutMoney2(row.amount).toFixed(2);
}

export function countsAndPercents(
  preview: { counts: { update: number } },
  rows: Row[],
) {
  const [row] = rows;
  return [
    preview.counts.update.toLocaleString(),
    rows.length.toLocaleString("en-US"),
    `${Math.round(row.rate * 100)}%`,
    PERCENT.format(row.rate),
    SHARE.format(row.rate),
    (row.rate * 100).toFixed(1),
    row.feePercent.toFixed(1),
    row.rate.toLocaleString("en-US", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    row.priceInPoints.toLocaleString("en-US", { maximumFractionDigits: 0 }),
    CASHBACK.format(row.rate),
    row.rewards.length.toLocaleString("en-US"),
    NUMBER.format(row.rewards.length),
  ];
}

export function Upload() {
  return <input type="file" accept="image/*" aria-label="Logo" />;
}

export function bangkokDates(row: Row) {
  return [
    row.createdAt.toLocaleDateString("en-GB", { timeZone: BANGKOK_TIMEZONE }),
    row.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Bangkok" }),
    new Date(row.createdAt).toLocaleString("en-GB", { timeZone: BANGKOK }),
    row.payoutDate.toLocaleString("en-GB", { timeZone: BANGKOK }),
    new Intl.DateTimeFormat("en-GB", BANGKOK_DAY).format(row.createdAt),
    // guard-ok: viewer-zone-date a label date built at UTC midnight and read back in UTC
    new Intl.DateTimeFormat("en-GB", { timeZone: "UTC" }).format(row.createdAt),
  ];
}

/** The kit's motion utilities, and copy that only looks like motion. */
export function KitMotion({ open }: { open: boolean }) {
  return (
    <div
      className={`transition-ggc duration-ggc-medium ${open ? "ease-ggc-enter" : "ease-ggc-exit"} motion-reduce:transition-none`}
    >
      <span className="ease-ggc-spring duration-ggc-micro transition-colors" />
      <p>A duration-free plan, with ease-of-use notes.</p>
      <p>Members ease-into a duration-3x plan.</p>
      <p>New members get an ease-in period.</p>
      <img src="/icons/ease-out.svg" alt="A gradual ease-out of the old plan" />
    </div>
  );
}
