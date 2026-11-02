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
import { cutMoneyToMinor } from "@gogocash/contracts";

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

const NUMERIC_STRING = /^(-?)(\d+)(?:\.(\d+))?$/;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const HUNDRED = BigInt(100);
const MICRO_PER_MINOR = BigInt(1_000_000);

/**
 * Whole satang (or cents) in a plain decimal string, cut toward zero, never
 * rounded, done on the digits so no binary float is involved at any size.
 *
 * It applies the float guard of `cutMoneyToMinor` (the satang is read to a
 * millionth, half-up, before the cut), so a string and the number it spells
 * cut the same way: "0.7999999999999999" is 80 satang, as 0.7 + 0.1 is.
 */
function minorOfDecimal(sign: string, whole: string, fraction = ""): bigint {
  const digits = `${fraction}000000000`.slice(0, 9);
  let micro = BigInt(`${whole}${digits.slice(0, 8)}`);
  if (digits[8] >= "5") micro += ONE;
  const minor = micro / MICRO_PER_MINOR;
  return sign === "-" ? -minor : minor;
}

/**
 * Whole satang (or cents) in a number, through the shared cut
 * (`cutMoneyToMinor`, the core of `cutMoney2`). A whole number is taken as it
 * is: every double past 2^52 is whole, and scaling one by 100 could step a
 * satang.
 */
function minorOfNumber(amount: number): bigint {
  if (Number.isInteger(amount)) return BigInt(amount) * HUNDRED;
  return BigInt(cutMoneyToMinor(amount));
}

/** `-1,234.56` from whole satang, with no float in between. */
function printMinor(minor: bigint): string {
  const negative = minor < ZERO;
  const digits = (negative ? -minor : minor).toString().padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${whole}.${digits.slice(-2)}`;
}

/**
 * `1,290.00 THB`: two decimals, thousands commas, then the currency code.
 *
 * Cut to 2 decimals, never rounded (#3106, the shared `cutMoney2` rule):
 * 49.995 is "49.99", 1.239 is "1.23", -1.239 is "-1.23" (toward zero, so a
 * reversal cancels its line). A number goes through the shared cut; a numeric
 * string is cut on its digits, so "12345678901234567890.129" keeps every digit
 * and prints "12,345,678,901,234,567,890.12". Cutting an amount that was
 * already cut changes nothing. Anything that is not a finite number or a plain
 * decimal string prints "—".
 */
export function formatMoney(
  amount: number | string | null | undefined,
  currency = "THB",
): string {
  let minor: bigint;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) return EMPTY_VALUE;
    minor = minorOfNumber(amount);
  } else if (typeof amount === "string") {
    const match = NUMERIC_STRING.exec(amount.trim());
    if (!match) return EMPTY_VALUE;
    minor = minorOfDecimal(match[1], match[2], match[3]);
  } else {
    return EMPTY_VALUE;
  }
  return `${printMinor(minor)} ${currency}`;
}
