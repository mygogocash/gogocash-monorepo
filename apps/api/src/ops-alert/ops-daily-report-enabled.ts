/**
 * Kill switch for the 06:00 daily ops report (#2878).
 *
 * OPT-IN: only the literal `true` (trimmed, any case) turns it on, so a
 * missing or mistyped variable never starts a new daily email. Same idiom as
 * `REFERRAL_BONUS_ENABLED`. It sits on top of `CRON_ENABLED`, which picks the
 * stack that owns the crons (the worker); this switch decides whether that
 * owner sends the report at all.
 *
 * Read on every tick, so flipping it takes effect at the next 06:00 after the
 * service restarts with the new value.
 */
export const OPS_DAILY_REPORT_ENABLED_ENV = 'OPS_DAILY_REPORT_ENABLED';

export function isOpsDailyReportEnabled(
  raw: string | undefined = process.env[OPS_DAILY_REPORT_ENABLED_ENV],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}
