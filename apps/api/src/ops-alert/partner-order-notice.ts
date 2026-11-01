/**
 * #3133 C1/F3 — order-notice health: settings and value helpers.
 *
 * Dependency-free so unit tests need no Nest.
 *
 * The three alert switches are OPT-IN and fail-closed, the same idiom as
 * `OPS_DAILY_REPORT_ENABLED`: only the literal `1` turns one on; unset, `0`,
 * `true` and `' 1 '` keep it off. They ship off until the email alert plan
 * names who gets each alert. The notice log itself has no switch: it is
 * write-only bookkeeping that can never fail or delay a postback.
 */

export const INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV =
  'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED';
export const CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV =
  'CONVERSION_SAVE_FAILURE_ALERT_ENABLED';
export const OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV =
  'OVERDUE_CONFIRMATION_ALERT_ENABLED';

/** Gaps of up to ~17 hours are normal; owner decision 2 Oct 2026: alert at 24. */
export const INVOLVE_NOTICE_SILENCE_HOURS = 24;
export const INVOLVE_NOTICE_SILENCE_AFTER_MS =
  INVOLVE_NOTICE_SILENCE_HOURS * 60 * 60 * 1000;

export const INVOLVE_NOTICE_PARTNER = 'involve';

/**
 * #3107 D36: the order-notice log reason for an Involve postback that would
 * have approved an order we store, or recorded Involve's `paid` word for one,
 * and so wrote nothing and waits for the daily pull. The ingest writes it
 * (`POSTBACK_AWAITS_PULL_REASON` in conversion-ingest.service.ts; the ingest
 * spec pins that the two agree) and the 06:00 daily ops report counts it.
 */
export const POSTBACK_AWAITS_PULL_NOTICE_REASON = 'postback_awaits_pull';

export function isInvolveNoticeSilenceAlertEnabled(
  raw: string | undefined = process.env[
    INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw === '1';
}

export function isConversionSaveFailureAlertEnabled(
  raw: string | undefined = process.env[
    CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw === '1';
}

export function isOverdueConfirmationAlertEnabled(
  raw: string | undefined = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV],
): boolean {
  return raw === '1';
}

/** Bangkok calendar day `yyyy-mm-dd`, the day identity of an alert window. */
export function bangkokDayKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const at = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${at('year')}-${at('month')}-${at('day')}`;
}

/**
 * A closed-vocabulary code (`unmatched_attribution`, `pending`), or undefined.
 *
 * Reasons and statuses come from our own mapper and quarantine rules, but a
 * status can echo the partner's query value. Anything that is not a short
 * lowercase code is dropped rather than stored, so free text from a request
 * can never reach the log or an email.
 */
export function noticeCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toLowerCase();
  return /^[a-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

/**
 * The partner's conversion id, when it looks like one. Involve sends digits;
 * other partners use short alphanumeric ids. Anything longer or with other
 * characters is dropped, so a malformed query value is never stored.
 */
export function noticeConversionId(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const id = String(value).trim();
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(id) ? id : undefined;
}

/** A positive whole offer id, or undefined. */
export function noticeOfferId(value: unknown): number | undefined {
  const id = typeof value === 'number' ? value : Number.NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
