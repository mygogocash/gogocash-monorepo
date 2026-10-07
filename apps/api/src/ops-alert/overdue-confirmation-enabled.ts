/**
 * Kill switch for the overdue shop-confirmation alert (#3133 F3).
 *
 * OPT-IN: only the literal `true` (trimmed, any case) turns it on. Ship dark
 * until the email alert plan names recipients. Sits on top of `CRON_ENABLED`.
 */
export const OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV =
  'OVERDUE_CONFIRMATION_ALERT_ENABLED';

export function isOverdueConfirmationAlertEnabled(
  raw: string | undefined = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}
