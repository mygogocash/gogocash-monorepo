/**
 * Kill switch for conversion save-failure alerts (#3133 F3).
 *
 * OPT-IN: only the literal `true` (trimmed, any case) turns it on. Ship dark
 * until the email alert plan names recipients.
 */
export const CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV =
  'CONVERSION_SAVE_FAILURE_ALERT_ENABLED';

export function isConversionSaveFailureAlertEnabled(
  raw: string | undefined = process.env[
    CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV
  ],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}
