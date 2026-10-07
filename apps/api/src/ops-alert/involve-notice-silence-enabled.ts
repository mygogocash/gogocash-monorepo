/**
 * Kill switch for the 24h Involve notice-silence alert (#3133 C1).
 *
 * OPT-IN: only the literal `true` (trimmed, any case) turns it on, so a
 * missing or mistyped variable never starts a new email. Same idiom as
 * `OPS_DAILY_REPORT_ENABLED`. Sits on top of `CRON_ENABLED`.
 */
export const INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV =
  'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED';

export function isInvolveNoticeSilenceAlertEnabled(
  raw: string | undefined = process.env[
    INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}
