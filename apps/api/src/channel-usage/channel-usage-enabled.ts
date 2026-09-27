/**
 * Fail-closed gate for the daily LINE quota snapshot (plan §12).
 *
 * Only the literal `1` opens it — unset, `0`, `true` or `' 1 '` keep it off.
 * The cron additionally requires the `CRON_ENABLED` owner. With the flag off
 * no LINE quota call is made; `GET /admin/channel-usage` still serves the
 * database counts and reports the LINE fields as null.
 */
export function isChannelUsageSnapshotEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.CHANNEL_USAGE_SNAPSHOT_ENABLED === '1';
}
