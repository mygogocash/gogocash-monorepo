/**
 * The over-reach guard: every shape a redesign guard is most likely to catch by
 * mistake, used correctly. `redesignGuardsContract.test.ts` asserts the gate
 * says nothing about this file. A doc comment may quote `amount.toFixed(2)`.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
import { BANGKOK_TIMEZONE, cutMoney2 } from "@gogocash/contracts";

const BANGKOK = "Asia/Bangkok";

const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

type Row = { amount: number; rate: number; createdAt: Date };

export function cutMoney(row: Row) {
  return cutMoney2(row.amount).toFixed(2);
}

export function counts(preview: { counts: { update: number } }, rows: Row[]) {
  return [
    preview.counts.update.toLocaleString(),
    rows.length.toLocaleString("en-US"),
    `${Math.round(rows[0].rate * 100)}%`,
    PERCENT.format(rows[0].rate),
    (rows[0].rate * 100).toFixed(1),
  ];
}

export function bangkokDates(row: Row) {
  return [
    row.createdAt.toLocaleDateString("en-GB", { timeZone: BANGKOK_TIMEZONE }),
    row.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Bangkok" }),
    new Intl.DateTimeFormat("en-GB", { timeZone: BANGKOK }).format(
      row.createdAt,
    ),
    // guard-ok: a label date built at UTC midnight and read back in UTC.
    new Intl.DateTimeFormat("en-GB", { timeZone: "UTC" }).format(row.createdAt),
  ];
}
