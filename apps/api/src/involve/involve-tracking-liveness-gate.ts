/**
 * Hop-probe kill switch. Unset = enabled. Only the literal string `false`
 * disables, matching CRON_ENABLED / WITHDRAWALS_ENABLED.
 */
export function isTrackingLivenessProbesEnabled(
  raw: string | undefined = process.env.TRACKING_LIVENESS_PROBES_ENABLED,
): boolean {
  return raw !== 'false';
}
