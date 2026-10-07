/**
 * #3133 C1/F3 — notice-health settings and outcome helpers.
 *
 * Dependency-free so unit tests need no Nest. OPT-IN alert flags follow the
 * `UNTAGGED_ORDER_ALERT_ENABLED` / `OPS_DAILY_REPORT_ENABLED` idiom: only the
 * literal `true` sends, so a missing variable ships dark until the email plan
 * names recipients and the founder flips the switch.
 */

export const INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV =
  'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED';
export const CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV =
  'CONVERSION_SAVE_FAILURE_ALERT_ENABLED';
export const OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV =
  'OVERDUE_CONFIRMATION_ALERT_ENABLED';

/** Gaps up to ~17h are normal; owner decision 2 Oct 2026: alert at 24h. */
export const INVOLVE_NOTICE_SILENCE_AFTER_MS = 24 * 60 * 60 * 1000;

export const INVOLVE_NOTICE_PARTNER = 'involve';

export function isInvolveNoticeSilenceAlertEnabled(
  raw: string | undefined = process.env[
    INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

export function isConversionSaveFailureAlertEnabled(
  raw: string | undefined = process.env[
    CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

export function isOverdueConfirmationAlertEnabled(
  raw: string | undefined = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

/** Bangkok calendar day key `yyyy-mm-dd` for occurrence ids and daily totals. */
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
