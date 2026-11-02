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

const NUMERIC_STRING = /^(-?)(\d+)(?:\.(\d+))?$/;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const HUNDRED = BigInt(100);
const MICRO_PER_MINOR = BigInt(1_000_000);

const EXPONENT_FORM = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i;

/**
 * Whole satang (or cents) in a plain decimal, cut toward zero, never rounded,
 * done on the digits so no binary float is involved at any size.
 *
 * The satang is read to a millionth, half-up, before the cut: the float guard
 * of the shared `cutMoney2` rule, so binary noise cannot cost a satang.
 * "0.7999999999999999" (0.7 + 0.1) is 80 satang, and a string and the number
 * it spells always cut the same way.
 */
function minorOfDecimal(sign: string, whole: string, fraction = ""): bigint {
  const digits = `${fraction}000000000`.slice(0, 9);
  let micro = BigInt(`${whole}${digits.slice(0, 8)}`);
  if (digits[8] >= "5") micro += ONE;
  const minor = micro / MICRO_PER_MINOR;
  return sign === "-" ? -minor : minor;
}

/** "5e-7" or "1.5e+21" as plain sign, whole and fraction digits. */
function plainDigits(
  sign: string,
  whole: string,
  fraction: string,
  power: number,
): [string, string, string] {
  const digits = `${whole}${fraction}`;
  const point = whole.length + power;
  if (point <= 0) return [sign, "0", `${"0".repeat(-point)}${digits}`];
  if (point >= digits.length) {
    return [sign, `${digits}${"0".repeat(point - digits.length)}`, ""];
  }
  return [sign, digits.slice(0, point), digits.slice(point)];
}

/**
 * Whole satang (or cents) in a number, cut on the digits of its shortest
 * round-trip decimal (`String(amount)`), the same digits a person reads, with
 * no float arithmetic. A whole number is taken as it is, exactly, at any size.
 *
 * Not `cutMoneyToMinor(amount)`: it scales by 100 in a double first, and from
 * about 67 million up that product can land below the satang, so
 * 74,835,839.85 would print 74,835,839.84.
 */
function minorOfNumber(amount: number): bigint {
  if (Number.isInteger(amount)) return BigInt(amount) * HUNDRED;
  const text = String(amount);
  const plain = NUMERIC_STRING.exec(text);
  if (plain) return minorOfDecimal(plain[1], plain[2], plain[3]);
  const exp = EXPONENT_FORM.exec(text);
  if (!exp) return ZERO;
  return minorOfDecimal(
    ...plainDigits(exp[1], exp[2], exp[3] ?? "", Number(exp[4])),
  );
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
 * Cut to 2 decimals, never rounded (#3106, the `cutMoney2` rule): 49.995 is
 * "49.99", 1.239 is "1.23", -1.239 is "-1.23" (toward zero, so a reversal
 * cancels its line). Numbers and numeric strings are both cut on their decimal
 * digits, so 74835839.85 prints "74,835,839.85" and
 * "12345678901234567890.129" keeps every digit. Cutting an amount that was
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
