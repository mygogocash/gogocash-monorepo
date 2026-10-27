/**
 * Bank-open days for Thai commercial banks, using Bank of Thailand
 * financial-institution holidays (not the civil public-holiday list).
 *
 * Source:
 * - BOT Notification 31/2568 (B.E. 2569 / 2026), including Friday 2 Jan 2026
 *   nationwide extra holiday and Friday 16 Oct 2026 Bangkok extra holiday
 *   (IMF/World Bank meetings). HQ payouts go through Bangkok banks, so the
 *   Bangkok extra day is closed here.
 * - BOT 2027 announcement (Nation, 28 Aug 2026) for substitute Mondays.
 *
 * Weekends are always closed. A year missing from the table still closes
 * Saturday/Sunday and treats weekdays as open — late is better than silent.
 */

const BANGKOK = 'Asia/Bangkok';

/** YYYY-MM-DD observed closures. Saturday/Sunday are NOT listed. */
const THAI_BANK_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026 (B.E. 2569)
  '2026-01-01',
  '2026-01-02',
  '2026-03-03',
  '2026-04-06',
  '2026-04-13',
  '2026-04-14',
  '2026-04-15',
  '2026-05-01',
  '2026-05-04',
  '2026-06-01',
  '2026-06-03',
  '2026-07-28',
  '2026-07-29',
  '2026-08-12',
  '2026-10-13',
  '2026-10-16',
  '2026-10-23',
  '2026-12-07',
  '2026-12-10',
  '2026-12-31',
  // 2027 (B.E. 2570)
  '2027-01-01',
  '2027-02-22',
  '2027-04-06',
  '2027-04-13',
  '2027-04-14',
  '2027-04-15',
  '2027-05-03',
  '2027-05-04',
  '2027-05-20',
  '2027-06-03',
  '2027-07-19',
  '2027-07-28',
  '2027-08-12',
  '2027-10-13',
  '2027-10-25',
  '2027-12-06',
  '2027-12-10',
  '2027-12-31',
]);

/** Member-facing SLA: funds within 2–3 Thai bank working days. */
export const THAI_BANK_WITHDRAW_SLA_WORKING_DAYS = 3;

/** Remind when this many bank-open days have passed (one working day left). */
const THAI_BANK_WITHDRAW_SLA_REMIND_AFTER_WORKING_DAYS = 2;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function bangkokCalendarDate(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BANGKOK,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const atPart = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${atPart('year')}-${atPart('month')}-${atPart('day')}`;
}

export function formatBangkokDate(ymd: string): string {
  if (!YMD.test(ymd)) return ymd;
  const [year, month, day] = ymd.split('-');
  return `${day}-${month}-${year}`;
}

function weekdayInBangkok(ymd: string): number {
  // Civil YMD as UTC noon so the weekday is the same as Bangkok's (UTC+7).
  const [year, month, day] = ymd.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
}

function addCalendarDay(ymd: string, days: number): string {
  const [year, month, day] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0));
  return next.toISOString().slice(0, 10);
}

export function isThaiBankOpenDate(ymd: string): boolean {
  if (!YMD.test(ymd)) return false;
  const weekday = weekdayInBangkok(ymd);
  if (weekday === 0 || weekday === 6) return false;
  return !THAI_BANK_HOLIDAYS.has(ymd);
}

export function countThaiBankOpenDaysAfter(
  fromYmd: string,
  toYmd: string,
): number {
  if (toYmd <= fromYmd) return 0;
  let count = 0;
  let cursor = fromYmd;
  while (cursor < toYmd) {
    cursor = addCalendarDay(cursor, 1);
    if (isThaiBankOpenDate(cursor)) count += 1;
  }
  return count;
}

export function addThaiBankWorkingDaysAfter(
  fromYmd: string,
  workingDays: number,
): string {
  let cursor = fromYmd;
  let left = workingDays;
  while (left > 0) {
    cursor = addCalendarDay(cursor, 1);
    if (isThaiBankOpenDate(cursor)) left -= 1;
  }
  return cursor;
}

/** A paused-day count as whole, non-negative days. */
function wholePausedDays(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * The due date: the third bank-open day after the request, moved on by the
 * bank days the request spent waiting for the member's details (#3113).
 */
export function thaiBankSlaDueDate(
  createdAt: Date,
  pausedBankDays = 0,
): string {
  const requestYmd = bangkokCalendarDate(createdAt);
  return addThaiBankWorkingDaysAfter(
    requestYmd,
    THAI_BANK_WITHDRAW_SLA_WORKING_DAYS + wholePausedDays(pausedBankDays),
  );
}

/** Bank-open days used so far, the paused days left out (#3113). */
export function thaiBankSlaElapsedWorkingDays(
  createdAt: Date,
  now: Date,
  pausedBankDays = 0,
): number {
  return Math.max(
    0,
    countThaiBankOpenDaysAfter(
      bangkokCalendarDate(createdAt),
      bangkokCalendarDate(now),
    ) - wholePausedDays(pausedBankDays),
  );
}

export function thaiBankSlaIsNearlyDue(
  createdAt: Date,
  now: Date,
  pausedBankDays = 0,
): boolean {
  return (
    thaiBankSlaElapsedWorkingDays(createdAt, now, pausedBankDays) >=
    THAI_BANK_WITHDRAW_SLA_REMIND_AFTER_WORKING_DAYS
  );
}

/**
 * True once the Bangkok date is after the due date (#3113). A weekend or
 * holiday after the due date is already overdue: the promise was missed on
 * the due date.
 */
export function thaiBankSlaIsOverdue(
  createdAt: Date,
  now: Date,
  pausedBankDays = 0,
): boolean {
  return (
    bangkokCalendarDate(now) > thaiBankSlaDueDate(createdAt, pausedBankDays)
  );
}
