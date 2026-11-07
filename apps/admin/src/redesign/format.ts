/**
 * The guide's data formats (docs/design/admin-redesign/guide/README.md, "Data
 * formats"): `dd/mm/yyyy · hh:mm` on one line, date over time in a table cell,
 * and money as `1,290.00 THB`.
 *
 * Time zone: list cells (`formatDateTimeParts`, `formatDateTimeLine`, and so
 * `DateTimeCell`) print the viewer's local time, the same convention as
 * `@/lib/dateFormat` (53 admin screens). Admins work in Bangkok, so in practice
 * this is Asia/Bangkok. A page whose times are all on the Bangkok clock (day
 * groups, a scorecard's window) uses the Bangkok forms below instead. Either
 * way the page header's one zone note names the clock the page really uses
 * (`timeZoneNoteText`). A date-only string (`yyyy-mm-dd`) keeps its calendar
 * day and has no time.
 *
 * Missing or unreadable input prints one em dash, "—", everywhere in this file
 * (and an empty `time` in the parts form, so a table cell shows one dash, not
 * two).
 */
import { formatDate, formatTime, type DateInput } from "@/lib/dateFormat";

import { readViewerClock, type ViewerClock } from "./viewerClock";

export const EMPTY_VALUE = "—";

/** The clock a page's times are printed on: the viewer's own, or Bangkok's. */
export type TimeClock = "viewer" | "bangkok";

export const BANGKOK_TIME_NOTE = "Times in Bangkok time";

/** Bangkok in `Date#getTimezoneOffset` terms: UTC+7, no daylight saving. */
const BANGKOK_OFFSET_MINUTES = -420;

/**
 * The one zone note a page header carries where the page shows times
 * (`PageHeader`'s `timeZoneNote`; no row repeats it), true for every viewer
 * (review M1 on #5806). A page on the Bangkok clock says Bangkok time. A page
 * on the viewer's clock says Bangkok time only when the viewer's clock is
 * Bangkok's (Bangkok, or another UTC+7 zone such as Ho Chi Minh City);
 * otherwise it names the viewer's own zone, so an admin in Manila reads
 * "Times in your device's time zone (Asia/Manila)" over cells on Manila's
 * clock.
 */
export function timeZoneNoteText(
  clock: TimeClock,
  viewer: ViewerClock = readViewerClock(),
): string {
  if (clock === "bangkok" || viewer.offsetMinutes === BANGKOK_OFFSET_MINUTES) {
    return BANGKOK_TIME_NOTE;
  }
  return viewer.zone
    ? `Times in your device's time zone (${viewer.zone})`
    : "Times in your device's time zone";
}

export type DateTimeParts = { date: string; time: string };

/**
 * `{ date: "14/10/2026", time: "20:41" }`; time is "" for date-only input.
 * `seconds` gives "20:41:07", for a page that needs the second (an audit row).
 */
export function formatDateTimeParts(
  value: DateInput,
  { seconds = false }: { seconds?: boolean } = {},
): DateTimeParts {
  const date = formatDate(value, EMPTY_VALUE);
  if (date === EMPTY_VALUE) return { date: EMPTY_VALUE, time: "" };
  return { date, time: formatTime(value, { seconds, fallback: "" }) };
}

/**
 * `14/10/2026 · 20:41`, or just the date for date-only input. `seconds` gives
 * `14/10/2026 · 20:41:07`.
 */
export function formatDateTimeLine(
  value: DateInput,
  { seconds = false }: { seconds?: boolean } = {},
): string {
  const { date, time } = formatDateTimeParts(value, { seconds });
  return time ? `${date} · ${time}` : date;
}

const BANGKOK_CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  // 00 to 23: midnight is 00:00 on the new day, never 24:00.
  hourCycle: "h23",
});

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The Bangkok clock's parts; null for missing, date-only or unreadable input. */
function bangkokParts(value: DateInput): Record<string, string> | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && DATE_ONLY.test(value)) return null;
  const at = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(at.getTime())) return null;
  return Object.fromEntries(
    BANGKOK_CLOCK.formatToParts(at).map((part) => [part.type, part.value]),
  );
}

/**
 * `21:05`: the time of day on the Bangkok clock, whatever the viewer's zone,
 * for a row under a Bangkok day header (Platform activity). Missing,
 * date-only or unreadable input is one "—".
 */
export function formatBangkokTime(value: DateInput): string {
  const parts = bangkokParts(value);
  return parts ? `${parts.hour}:${parts.minute}` : EMPTY_VALUE;
}

/**
 * `01/11/2026 · 21:05`: `formatDateTimeLine` on the Bangkok clock, for a page
 * whose times are all Bangkok's (the Platform activity panel's Filed line).
 * A date-only string prints its date alone; unreadable input is one "—".
 */
export function formatBangkokDateTimeLine(value: DateInput): string {
  if (typeof value === "string" && DATE_ONLY.test(value)) {
    return formatDate(value, EMPTY_VALUE);
  }
  const parts = bangkokParts(value);
  return parts
    ? `${parts.day}/${parts.month}/${parts.year} · ${parts.hour}:${parts.minute}`
    : EMPTY_VALUE;
}

const NUMERIC_STRING = /^(-?)(\d+)(?:\.(\d+))?$/;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const HUNDRED = BigInt(100);
const MICRO_PER_MINOR = BigInt(1_000_000);

/**
 * Whole satang (or cents) in a plain decimal, cut toward zero, never rounded,
 * done on the digits so no binary float is involved at any size.
 *
 * The satang is read to a millionth, half-up, before the cut: the float guard
 * of the shared `cutMoney2` rule, so binary noise cannot cost a satang.
 * "0.7999999999999999" (0.7 + 0.1) is 80 satang, and a string and the number
 * it spells always cut the same way.
 *
 * The guard is absolute, as in `cutMoney2`. A double computed by arithmetic
 * can carry noise wider than a millionth of a satang from about 67 million up,
 * so such a sum can still print a satang low (99999999.99 - 0.01 prints
 * "99,999,999.97"). The redesign gets totals already cut by the server
 * (`sumMoneyLines`); the shared cut and this one change together in #5322.
 */
function minorOfDecimal(sign: string, whole: string, fraction = ""): bigint {
  const digits = `${fraction}000000000`.slice(0, 9);
  let micro = BigInt(`${whole}${digits.slice(0, 8)}`);
  if (digits[8] >= "5") micro += ONE;
  const minor = micro / MICRO_PER_MINOR;
  return sign === "-" ? -minor : minor;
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
  // The rest print in exponent form, which `String` uses only from 1e21 up
  // (every such double is whole, handled above) or below 1e-6: far less than
  // a satang.
  return ZERO;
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
