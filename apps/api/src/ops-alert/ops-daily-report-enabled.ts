/**
 * Kill switch for the 06:00 daily ops report (#2878).
 *
 * OPT-IN and fail-closed: only the literal `1` turns it on; unset, `0`,
 * `true` and `' 1 '` keep it off, so a missing or mistyped variable never
 * starts a new daily email. The same idiom as
 * `MULTI_LINK_RATE_REFRESH_ENABLED`, the 05:00 job whose results the report
 * reads. It sits on top of `CRON_ENABLED`, which picks the stack that owns
 * the crons (the worker); this switch decides whether that owner sends the
 * report at all.
 *
 * Read on every tick, so flipping it takes effect at the next 06:00 after the
 * service restarts with the new value.
 */
export const OPS_DAILY_REPORT_ENABLED_ENV = 'OPS_DAILY_REPORT_ENABLED';

export function isOpsDailyReportEnabled(
  raw: string | undefined = process.env[OPS_DAILY_REPORT_ENABLED_ENV],
): boolean {
  return raw === '1';
}
