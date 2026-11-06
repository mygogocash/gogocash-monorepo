import { BadRequestException } from '@nestjs/common';
import { MISSING_ORDER_CLAIM_MAX_AGE_DAYS } from './missing-order-claim-window';

/**
 * #5497 — read a missing-order claim's order ID, amount and purchase date
 * exactly as the apps send them, and name the field to fix when one is wrong.
 *
 * The customer app (Android, iOS and the web build, store version 1.0.12
 * included) posts the purchase date as DD-MM-YYYY, the format of its shared
 * date field (`apps/app/src/lib/birthdate.ts`), and the amount as the member
 * typed it. The server used to read them with `new Date()` and `Number()`:
 * `new Date('30-10-2026')` is Invalid Date, `new Date('01-10-2026')` is
 * 10 January, and `Number('1,250')` is NaN. From 10 Oct to 4 Nov 2026 no
 * claim was saved, and the one message ("Order ID, purchase date, and amount
 * must be valid.") did not say which field was wrong.
 *
 * The app shows the server's message to the member, so each message below
 * names one field and how to fix it. The messages are joined when more than
 * one field is wrong.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Thailand has no daylight saving time, so Bangkok is always UTC+7. */
const BANGKOK_UTC_OFFSET_MS = 7 * HOUR_MS;

/**
 * The time zone furthest ahead (UTC+14). The app's picker offers the device's
 * own today, and a member east of Bangkok reaches the next day first, so a day
 * that has already started there is not refused as a future day.
 */
const FURTHEST_AHEAD_ZONE_MS = 14 * HOUR_MS;

const ORDER_ID_REQUIRED_MESSAGE = 'Order ID is required.';
const ORDER_ID_TOO_LONG_MESSAGE = 'Order ID must be 100 characters or fewer.';
const AMOUNT_NOT_A_NUMBER_MESSAGE =
  'Amount must be a number in baht, such as 1250 or 1,250.50.';
const AMOUNT_NOT_POSITIVE_MESSAGE = 'Amount must be more than 0.';
const AMOUNT_TOO_LARGE_MESSAGE = 'Amount is too large for one order.';
const PURCHASE_DATE_NOT_A_DATE_MESSAGE =
  'Purchase date must be a real date, such as 30-10-2026 (day-month-year).';
const PURCHASE_DATE_IN_FUTURE_MESSAGE =
  'Purchase date cannot be in the future.';
const PURCHASE_DATE_TOO_OLD_MESSAGE = `Purchase date must be within the last ${MISSING_ORDER_CLAIM_MAX_AGE_DAYS} days.`;

/**
 * #5497 review H1: the longest text each field may have, checked before
 * anything else reads it. The route is multipart and multer accepts a text
 * field of up to 1 MiB, so the cap is what keeps every read below cheap.
 * `SaveMissingOrderDto` applies the same caps with the same words, so the
 * request is refused before the service runs; this reader checks them again
 * because it is the one source of truth for the claim's fields.
 *
 * - Order ID: 100 characters, well above any partner's order or booking ID.
 * - Amount: 32 characters; "฿ 9,999,999,999,999.99" is 22.
 * - Purchase date: 40 characters; "2026-10-28T03:15:00.000+07:00" is 29.
 */
export const MISSING_ORDER_CLAIM_TEXT_CAPS = {
  orderId: { maxLength: 100, message: ORDER_ID_TOO_LONG_MESSAGE },
  amount: { maxLength: 32, message: AMOUNT_NOT_A_NUMBER_MESSAGE },
  purchaseDate: { maxLength: 40, message: PURCHASE_DATE_NOT_A_DATE_MESSAGE },
} as const;

/** The app's format: day first, the same separator twice, a 4-digit year. */
const DAY_MONTH_YEAR = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/;
/** An ISO calendar date with no time. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/**
 * An ISO date with a time and a zone ("Z" or an offset), read as the instant
 * it names. #5497 review L3: a time with no zone is refused, because
 * `new Date()` would read it in the server's own time zone.
 */
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * #5497 review M1 and L1: the only words or marks accepted around the
 * number are baht's, because the claim is stored as THB. Another currency
 * ("150.000 ₫", "$25", "USD 25"), a pasted order ID ("ORD12345"), brackets
 * or a percentage is refused, never read as baht.
 */
const BAHT_MARK = '(?:฿|THB|baht|บาท|บ\\.)';
/**
 * The amount as typed: an optional sign, an optional baht mark, the number
 * (digits, "," "." and the spaces between them), and an optional baht mark.
 * The sign may come before or after a leading mark ("-฿500", "฿-500"). It is
 * only ever run on a string within the 32-character cap.
 */
const AMOUNT_TEXT = new RegExp(
  `^([-+]?)\\s*(?:${BAHT_MARK}\\s*)?([-+]?)\\s*([\\d.,](?:[\\d.,\\s]*[\\d.,])?)\\s*${BAHT_MARK}?$`,
  'i',
);
/** A minus typed as U+2212, an en or em dash, or a small or full-width hyphen. */
const MINUS_LOOKALIKES = /[\u2212\u2013\u2014\uFE63\uFF0D]/g;
/** Spaces used to group thousands; `\s` includes the no-break kinds. */
const AMOUNT_SPACES = /\s/g;
/**
 * A number grouped with spaces ("1 250", "1 250 000,50"): one space before
 * each group of exactly three digits, and at most two decimals, so "12 50"
 * is refused rather than read as 1250.
 */
const SPACE_GROUPED = /^[1-9]\d{0,2}(?:\s\d{3})+(?:[.,]\d{0,2})?$/;
/**
 * #5497 review L2: 13 whole digits and 2 decimals are 15 significant
 * digits, the most a stored number (a double) keeps exactly as typed.
 */
const AMOUNT_MAX_WHOLE_DIGITS = 13;
/** Baht has 2 decimals (#3106: money is cut to 2 decimals, never rounded). */
const AMOUNT_MAX_DECIMALS = 2;

type ParsedPurchaseDate =
  { kind: 'day'; date: Date } | { kind: 'instant'; date: Date };

/** A real calendar day as UTC midnight, or null (31-02 does not roll over). */
function calendarDay(year: number, month: number, day: number): Date | null {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function parsePurchaseDate(raw: string): ParsedPurchaseDate | null {
  const dayMonthYear = DAY_MONTH_YEAR.exec(raw);
  if (dayMonthYear) {
    const date = calendarDay(
      Number(dayMonthYear[4]),
      Number(dayMonthYear[3]),
      Number(dayMonthYear[1]),
    );
    return date ? { kind: 'day', date } : null;
  }
  const isoDate = ISO_DATE.exec(raw);
  if (isoDate) {
    const date = calendarDay(
      Number(isoDate[1]),
      Number(isoDate[2]),
      Number(isoDate[3]),
    );
    return date ? { kind: 'day', date } : null;
  }
  if (ISO_DATE_TIME.test(raw)) {
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : { kind: 'instant', date };
  }
  return null;
}

/**
 * #1433 and #3115 — the claim window, enforced here and not only in the
 * picker. Beyond it the partner-network data a claim is checked against no
 * longer exists, and filing closes on day 85, five days before the partner's
 * own 90-day limit, so the team can still send it. A future date is a typo or
 * a probe, not a missing order.
 *
 * A calendar day (the apps send one) is counted in whole Bangkok days: day 85
 * is still open, which is the earliest day the app's picker offers. Counting
 * hours from UTC midnight refused that day all day long, and refused today
 * before 07:00 in Bangkok as a future date. A date with a time keeps the
 * hour-based check it always had.
 */
function purchaseDateWindowMessage(
  parsed: ParsedPurchaseDate,
  now: Date,
): string | null {
  if (parsed.kind === 'instant') {
    const ageMs = now.getTime() - parsed.date.getTime();
    if (ageMs < 0) return PURCHASE_DATE_IN_FUTURE_MESSAGE;
    if (ageMs > MISSING_ORDER_CLAIM_MAX_AGE_DAYS * DAY_MS) {
      return PURCHASE_DATE_TOO_OLD_MESSAGE;
    }
    return null;
  }
  const day = Math.round(parsed.date.getTime() / DAY_MS);
  const latestDay = Math.floor(
    (now.getTime() + FURTHEST_AHEAD_ZONE_MS) / DAY_MS,
  );
  const bangkokToday = Math.floor(
    (now.getTime() + BANGKOK_UTC_OFFSET_MS) / DAY_MS,
  );
  if (day > latestDay) return PURCHASE_DATE_IN_FUTURE_MESSAGE;
  if (day < bangkokToday - MISSING_ORDER_CLAIM_MAX_AGE_DAYS) {
    return PURCHASE_DATE_TOO_OLD_MESSAGE;
  }
  return null;
}

/**
 * The amount as the member typed it, in baht; `'too large'` past what a
 * stored number keeps exactly; or null when it is not a baht amount. Over
 * the 32-character cap it is null before any pattern reads it (review H1).
 *
 * Accepted: a baht mark before or after the number (฿, THB, baht, บาท, บ.),
 * a sign, spaces that group thousands ("1 250"), and one thousands
 * separator style. With both "," and "."
 * the last one is the decimal point ("1,250.50" and "1.250,50"). One kind
 * used more than once groups thousands ("1,250,000" and "150.000.000"). One
 * separator before exactly three last digits groups thousands too ("1,250",
 * "99.999" and "150.000"), because baht has two decimals; otherwise it is the
 * decimal point ("1250.50", or "12,50" from a keypad whose decimal key is a
 * comma). A thousands group has exactly three digits and never follows a
 * lone 0, so a date typed into the amount ("12.5.2026") and "0.500" are
 * refused. More than two decimals are refused, never cut (review M2).
 */
function parseAmount(raw: string): number | 'too large' | null {
  if (raw.length > MISSING_ORDER_CLAIM_TEXT_CAPS.amount.maxLength) return null;
  const match = AMOUNT_TEXT.exec(raw.trim().replace(MINUS_LOOKALIKES, '-'));
  if (!match) return null;
  const [, signBeforeMark, signAfterMark, number] = match;
  if (signBeforeMark && signAfterMark) return null;
  const negative = (signBeforeMark || signAfterMark) === '-';
  if (/\s/.test(number) && !SPACE_GROUPED.test(number)) return null;
  const body = number.replace(AMOUNT_SPACES, '');

  const separators = body.replace(/\d/g, '');
  const last = separators[separators.length - 1];
  let decimalSeparator: string | null = null;
  let groupSeparator: string | null = null;
  if (last && new Set(separators).size === 2) {
    decimalSeparator = last;
    groupSeparator = last === '.' ? ',' : '.';
  } else if (last && (separators.length > 1 || /[.,]\d{3}$/.test(body))) {
    groupSeparator = last;
  } else if (last) {
    decimalSeparator = last;
  }

  const parts = decimalSeparator ? body.split(decimalSeparator) : [body];
  if (parts.length > 2) return null;
  let [whole] = parts;
  const fraction = parts[1] ?? '';
  if (fraction.length > AMOUNT_MAX_DECIMALS) return null;
  if (groupSeparator) {
    const grouped = new RegExp(`^[1-9]\\d{0,2}(\\${groupSeparator}\\d{3})+$`);
    if (!grouped.test(whole)) return null;
    whole = whole.split(groupSeparator).join('');
  }
  if (!whole && !fraction) return null;
  if (whole.replace(/^0+/, '').length > AMOUNT_MAX_WHOLE_DIGITS) {
    return 'too large';
  }

  const value = Number(`${whole || '0'}.${fraction || '0'}`);
  return negative ? -value : value;
}

/**
 * The claim's order ID, amount and purchase date, ready to store, or a 400
 * that names every field to fix. A calendar day is stored as UTC midnight,
 * as `new Date('2026-10-30')` always stored it, so the app's list (which
 * shows the first ten characters) and the tap lookup read the same day.
 */
export function readMissingOrderClaimFields(
  input: { orderId?: unknown; amount?: unknown; purchaseDate?: unknown },
  now: Date,
): { orderId: string; amount: number; purchaseDate: Date } {
  const problems: string[] = [];

  const rawOrderId = typeof input.orderId === 'string' ? input.orderId : '';
  const orderIdTooLong =
    rawOrderId.length > MISSING_ORDER_CLAIM_TEXT_CAPS.orderId.maxLength;
  const orderId = orderIdTooLong ? '' : rawOrderId.trim();
  if (orderIdTooLong) problems.push(ORDER_ID_TOO_LONG_MESSAGE);
  else if (!orderId) problems.push(ORDER_ID_REQUIRED_MESSAGE);

  const amount =
    typeof input.amount === 'string' ? parseAmount(input.amount) : null;
  if (amount === null) problems.push(AMOUNT_NOT_A_NUMBER_MESSAGE);
  else if (amount === 'too large') problems.push(AMOUNT_TOO_LARGE_MESSAGE);
  else if (amount <= 0) problems.push(AMOUNT_NOT_POSITIVE_MESSAGE);

  const parsedDate =
    typeof input.purchaseDate === 'string' &&
    input.purchaseDate.length <=
      MISSING_ORDER_CLAIM_TEXT_CAPS.purchaseDate.maxLength
      ? parsePurchaseDate(input.purchaseDate.trim())
      : null;
  if (!parsedDate) {
    problems.push(PURCHASE_DATE_NOT_A_DATE_MESSAGE);
  } else {
    const windowMessage = purchaseDateWindowMessage(parsedDate, now);
    if (windowMessage) problems.push(windowMessage);
  }

  if (problems.length > 0 || typeof amount !== 'number' || !parsedDate) {
    throw new BadRequestException(problems.join(' '));
  }
  return { orderId, amount, purchaseDate: parsedDate.date };
}
