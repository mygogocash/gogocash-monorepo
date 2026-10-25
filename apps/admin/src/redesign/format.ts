/**
 * The guide's data formats (docs/design/admin-redesign/guide/README.md, "Data
 * formats"): `dd/mm/yyyy · hh:mm` on one line, date over time in a table cell,
 * and money as `1,290.00 THB`.
 *
 * Time zone: the viewer's local time, the same convention as `@/lib/dateFormat`
 * (53 admin screens). Admins work in Bangkok, so in practice this is
 * Asia/Bangkok. A date-only string (`yyyy-mm-dd`) keeps its calendar day and
 * has no time.
 *
 * Missing or unreadable input prints one em dash, "—", everywhere in this file
 * (and an empty `time` in the parts form, so a table cell shows one dash, not
 * two).
 */
import { formatDate, formatTime, type DateInput } from "@/lib/dateFormat";

export const EMPTY_VALUE = "—";

export type DateTimeParts = { date: string; time: string };

/**
 * `{ date: "14/10/2026", time: "20:41" }`; time is "" for date-only input.
 * `seconds` gives "20:41:07", as the Withdraw board's Created column.
 */
export function formatDateTimeParts(
  value: DateInput,
  { seconds = false }: { seconds?: boolean } = {},
): DateTimeParts {
  const date = formatDate(value, EMPTY_VALUE);
  if (date === EMPTY_VALUE) return { date: EMPTY_VALUE, time: "" };
  return { date, time: formatTime(value, { seconds, fallback: "" }) };
}

/** `14/10/2026 · 20:41`, or just the date for date-only input. */
export function formatDateTimeLine(value: DateInput): string {
  const { date, time } = formatDateTimeParts(value);
  return time ? `${date} · ${time}` : date;
}

const MONEY = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const NUMERIC_STRING = /^-?\d+(?:\.\d+)?$/;

/**
 * `1,290.00 THB`: two decimals, thousands commas, then the currency code.
 *
 * No arithmetic. A numeric string goes to Intl as an exact decimal (Intl
 * NumberFormat v3), so "1234.005" rounds half-up to "1,234.01" without ever
 * becoming a binary float. Anything that is not a finite number or a plain
 * decimal string prints "—".
 */
export function formatMoney(
  amount: number | string | null | undefined,
  currency = "THB",
): string {
  let value: number | `${number}`;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) return EMPTY_VALUE;
    value = amount;
  } else if (typeof amount === "string") {
    const trimmed = amount.trim();
    if (!NUMERIC_STRING.test(trimmed)) return EMPTY_VALUE;
    value = trimmed as `${number}`;
  } else {
    return EMPTY_VALUE;
  }
  // Intl's types still say `number | bigint`; v3 also takes a decimal string.
  return `${MONEY.format(value as number)} ${currency}`;
}
