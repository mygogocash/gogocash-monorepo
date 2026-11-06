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
const NOTE_TOO_LONG_MESSAGE = 'Note must be 1000 characters or fewer.';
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
 * - Amount: 32 characters; "9,999,999,999,999.99" is 20.
 * - Purchase date: 40 characters; "2026-10-28T03:15:00.000+07:00" is 29.
 * - Note: 1000 characters (#5497 review round 2 L3). It was the one claim
 *   text field with no cap, so one claim could store 1 MiB of note for the
 *   admin to load. The reader counts UTF-16 units, so it is never looser than
 *   the DTO's `@MaxLength`, which counts an emoji as one character.
 */
export const MISSING_ORDER_CLAIM_TEXT_CAPS = {
  orderId: { maxLength: 100, message: ORDER_ID_TOO_LONG_MESSAGE },
  amount: { maxLength: 32, message: AMOUNT_NOT_A_NUMBER_MESSAGE },
  purchaseDate: { maxLength: 40, message: PURCHASE_DATE_NOT_A_DATE_MESSAGE },
  note: { maxLength: 1000, message: NOTE_TOO_LONG_MESSAGE },
} as const;

/** The app's format: day first, the same separator twice, a 4-digit year. */
const DAY_MONTH_YEAR = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/;
/** An ISO calendar date with no time. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/**
 * An ISO date with a time and a zone ("Z" or an offset), read as the instant
 * it names. #5497 review L3: a time with no zone is refused, because
 * `new Date()` would read it in the server's own time zone. Round 2 L1: its
 * year, month and day are captured so they are checked as a calendar day
 * first, because `new Date('2026-09-31T10:00Z')` rolls over to 1 October.
 */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * The amount as typed, and nothing else: an optional sign, the whole number
 * (plain digits, or "," before each group of exactly three digits), and "."
 * before at most two decimals (review M2: a third decimal is refused, never
 * cut). Only ever run on a trimmed string within the 32-character cap.
 *
 * #5497 review round 2 M1: this is the one shape the app reads the same way.
 * The phone's "Check before sending" sheet (MissingFillGuide.tsx) and the
 * "Claim sent" receipt (MissingSentGuide.tsx) show the typed amount as
 * `Number(amount.replace(/,/g, "")) || 0`, and builds already on phones keep
 * that reading until they update. Every amount accepted here is exactly that
 * figure, so the claim never stores a number the member was not shown. Any
 * other shape is refused, never read differently:
 * - "." is only ever the decimal point: "1.250" (the sheet shows 1.25) and
 *   "1.250.000" are refused, not read as thousands;
 * - "," only ever groups thousands: "12,50" (the sheet shows 1,250.00) and
 *   "1.250,50" are refused, not read as a decimal comma;
 * - no mark, word or space: "฿1,250", "1250 บาท" and "1 250" (the sheet
 *   shows 0.00) are refused, and so is another currency ("$25", "150.000 ₫"),
 *   a pasted order ID, a percentage or an exponent ("1e3").
 * A change to either reader must keep the two in step; the spec walks every
 * short string and checks each saved amount against the app's reading.
 */
const AMOUNT_TEXT = /^([-+]?)(\d+|[1-9]\d{0,2}(?:,\d{3})+)?(?:\.(\d*))?$/;
/** A minus typed as U+2212, an en or em dash, or a small or full-width hyphen. */
const MINUS_LOOKALIKES = /[\u2212\u2013\u2014\uFE63\uFF0D]/g;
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
  const isoDateTime = ISO_DATE_TIME.exec(raw);
  if (isoDateTime) {
    const realDay = calendarDay(
      Number(isoDateTime[1]),
      Number(isoDateTime[2]),
      Number(isoDateTime[3]),
    );
    if (!realDay) return null;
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
 * stored number keeps exactly; or null when it is not in the one shape the
 * app reads the same way (`AMOUNT_TEXT`). Over the 32-character cap it is
 * null before any pattern reads it (review H1). Accepted: "1250", "1250.50",
 * "1,250", "1,250.50", "+399", ".5" and "500.", with spaces around them.
 */
function parseAmount(raw: string): number | 'too large' | null {
  if (raw.length > MISSING_ORDER_CLAIM_TEXT_CAPS.amount.maxLength) return null;
  const match = AMOUNT_TEXT.exec(raw.trim().replace(MINUS_LOOKALIKES, '-'));
  if (!match) return null;
  const [, sign, grouped = '', fraction = ''] = match;
  if (fraction.length > AMOUNT_MAX_DECIMALS) return null;
  const whole = grouped.replace(/,/g, '');
  if (!whole && !fraction) return null;
  if (whole.replace(/^0+/, '').length > AMOUNT_MAX_WHOLE_DIGITS) {
    return 'too large';
  }

  const value = Number(`${whole || '0'}.${fraction || '0'}`);
  return sign === '-' ? -value : value;
}

/**
 * The claim's order ID, amount, purchase date and note, ready to store, or a
 * 400 that names every field to fix. A calendar day is stored as UTC midnight,
 * as `new Date('2026-10-30')` always stored it, so the app's list (which
 * shows the first ten characters) and the tap lookup read the same day.
 */
export function readMissingOrderClaimFields(
  input: {
    orderId?: unknown;
    amount?: unknown;
    purchaseDate?: unknown;
    note?: unknown;
  },
  now: Date,
): { orderId: string; amount: number; purchaseDate: Date; note: string } {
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

  const rawNote = typeof input.note === 'string' ? input.note : '';
  const noteTooLong =
    rawNote.length > MISSING_ORDER_CLAIM_TEXT_CAPS.note.maxLength;
  if (noteTooLong) problems.push(NOTE_TOO_LONG_MESSAGE);

  if (problems.length > 0 || typeof amount !== 'number' || !parsedDate) {
    throw new BadRequestException(problems.join(' '));
  }
  return {
    orderId,
    amount,
    purchaseDate: parsedDate.date,
    note: rawNote.trim(),
  };
}
