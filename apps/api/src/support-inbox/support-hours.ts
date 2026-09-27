import type { SupportChatHours, UserLocale } from '@gogocash/contracts';

/**
 * Support hours from config (plan D-7). The only source of hours copy: when
 * `SUPPORT_HOURS_JSON` is unset or invalid, no hours are shown anywhere and no
 * reply time is ever promised. Never an ETA — only the configured window.
 *
 * Shape (Asia/Bangkok, UTC+7 all year, one same-day window):
 *
 *   {"days":["mon","tue","wed","thu","fri"],"open":"09:00","close":"18:00"}
 *
 * - `days`: a non-empty set of `mon`..`sun`, no repeats.
 * - `open` / `close`: 24h `HH:MM`, `open` strictly before `close` (no
 *   overnight windows; `24:00` is not a time).
 * - Any other key is refused (a `tz` we silently ignored would show wrong
 *   hours), so a typo turns the hours copy off rather than making it wrong.
 *
 * The one parser for both the LINE auto-ack (S5) and the in-app chat (S10).
 */

const SUPPORT_HOURS_ENV = 'SUPPORT_HOURS_JSON';

const SUPPORT_WEEKDAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;
type SupportWeekday = (typeof SUPPORT_WEEKDAYS)[number];

export type SupportHours = {
  /** Week order (`mon` first), no repeats. */
  days: readonly SupportWeekday[];
  open: string;
  close: string;
};

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ALLOWED_KEYS = new Set(['days', 'open', 'close']);

function minutesOf(value: string): number {
  const [hh, mm] = value.split(':');
  return Number(hh) * 60 + Number(mm);
}

/**
 * Validates an already-decoded window: the `SUPPORT_HOURS_JSON` value, or a
 * window an in-app ack stored in `system_vars` and re-renders later.
 */
export function parseSupportHoursValue(value: unknown): SupportHours | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (Object.keys(rec).some((key) => !ALLOWED_KEYS.has(key))) return null;

  const { days, open, close } = rec;
  if (!Array.isArray(days) || days.length === 0) return null;
  const known: readonly string[] = SUPPORT_WEEKDAYS;
  if (days.some((day) => typeof day !== 'string' || !known.includes(day))) {
    return null;
  }
  if (new Set(days).size !== days.length) return null;
  if (typeof open !== 'string' || typeof close !== 'string') return null;
  if (!TIME_RE.test(open) || !TIME_RE.test(close)) return null;
  if (minutesOf(open) >= minutesOf(close)) return null;

  return {
    days: SUPPORT_WEEKDAYS.filter((day) => days.includes(day)),
    open,
    close,
  };
}

function parseSupportHours(raw: string): SupportHours | null {
  try {
    return parseSupportHoursValue(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * `invalid` is true when the variable is set but unusable, so the caller can
 * log that once (never the value). Unset or blank is not invalid.
 */
export function readSupportHours(env: NodeJS.Dict<string> = process.env): {
  hours: SupportHours | null;
  invalid: boolean;
} {
  const raw = env[SUPPORT_HOURS_ENV];
  if (typeof raw !== 'string' || !raw.trim()) {
    return { hours: null, invalid: false };
  }
  const hours = parseSupportHours(raw);
  return { hours, invalid: hours === null };
}

/** The weekday of a Bangkok wall-clock instant (ms, shifted by +7h). */
function weekdayOfLocal(localMs: number): SupportWeekday {
  // getUTCDay: 0 = Sunday. SUPPORT_WEEKDAYS starts on Monday.
  return SUPPORT_WEEKDAYS[(new Date(localMs).getUTCDay() + 6) % 7];
}

/** True when `now`, in Bangkok time, is inside the configured window. */
export function isWithinSupportHours(hours: SupportHours, now: Date): boolean {
  const local = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  if (!hours.days.includes(weekdayOfLocal(local.getTime()))) return false;
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  return minute >= minutesOf(hours.open) && minute < minutesOf(hours.close);
}

/** When the configured window next opens after `now` (null while open). */
function nextOpenAt(hours: SupportHours, now: Date): Date | null {
  if (isWithinSupportHours(hours, now)) return null;
  const local = now.getTime() + BANGKOK_OFFSET_MS;
  const localMidnight = local - (local % DAY_MS);
  for (let offset = 0; offset <= 7; offset += 1) {
    const dayStart = localMidnight + offset * DAY_MS;
    if (!hours.days.includes(weekdayOfLocal(dayStart))) continue;
    const opensLocal = dayStart + minutesOf(hours.open) * 60_000;
    if (opensLocal > local) return new Date(opensLocal - BANGKOK_OFFSET_MS);
  }
  return null;
}

type HoursCopy = {
  day: Record<SupportWeekday, string>;
  everyDay: string;
  window: (days: string, open: string, close: string) => string;
};

// th/vi: pending native review with the rest of the support copy (plan §9).
const HOURS_COPY: Record<UserLocale, HoursCopy> = {
  en: {
    day: {
      mon: 'Mon',
      tue: 'Tue',
      wed: 'Wed',
      thu: 'Thu',
      fri: 'Fri',
      sat: 'Sat',
      sun: 'Sun',
    },
    everyDay: 'every day',
    window: (days, open, close) => `${days}, ${open}–${close} (GMT+7)`,
  },
  th: {
    day: {
      mon: 'วันจันทร์',
      tue: 'วันอังคาร',
      wed: 'วันพุธ',
      thu: 'วันพฤหัสบดี',
      fri: 'วันศุกร์',
      sat: 'วันเสาร์',
      sun: 'วันอาทิตย์',
    },
    everyDay: 'ทุกวัน',
    window: (days, open, close) =>
      `${days} ${open}–${close} น. (เวลาประเทศไทย)`,
  },
  vi: {
    day: {
      mon: 'Thứ Hai',
      tue: 'Thứ Ba',
      wed: 'Thứ Tư',
      thu: 'Thứ Năm',
      fri: 'Thứ Sáu',
      sat: 'Thứ Bảy',
      sun: 'Chủ Nhật',
    },
    everyDay: 'hằng ngày',
    // Vietnam and Thailand share UTC+7, so the Bangkok window is local time.
    window: (days, open, close) => `${days}, ${open}–${close} (giờ Việt Nam)`,
  },
};

function isContiguousRun(days: readonly SupportWeekday[]): boolean {
  const first = SUPPORT_WEEKDAYS.indexOf(days[0]);
  return days.every((day, i) => SUPPORT_WEEKDAYS.indexOf(day) === first + i);
}

/**
 * The configured window as a phrase, e.g. `Mon–Fri, 09:00–18:00 (GMT+7)`.
 * Three or more consecutive days read as a range, all seven as "every day",
 * anything else as a list.
 */
export function formatSupportHoursWindow(
  hours: SupportHours,
  locale: UserLocale,
): string {
  const copy = HOURS_COPY[locale];
  const { days } = hours;
  let label: string;
  if (days.length === SUPPORT_WEEKDAYS.length) {
    label = copy.everyDay;
  } else if (days.length >= 3 && isContiguousRun(days)) {
    label = `${copy.day[days[0]]}–${copy.day[days[days.length - 1]]}`;
  } else {
    label = days.map((day) => copy.day[day]).join(', ');
  }
  return copy.window(label, hours.open, hours.close);
}

/** `GET /support/chat` `support_hours`, or null when hours are not configured. */
export function supportHoursSummary(
  hours: SupportHours | null,
  now: Date,
  locale: UserLocale,
): SupportChatHours | null {
  if (!hours) return null;
  const next = nextOpenAt(hours, now);
  return {
    open_now: isWithinSupportHours(hours, now),
    next_open_at: next ? next.toISOString() : null,
    label: formatSupportHoursWindow(hours, locale),
  };
}
