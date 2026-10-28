/**
 * Kill switch for the nightly Involve partner re-read. It stays on unless the
 * variable is exactly `false`: unset, empty and `False` all keep it running.
 * Read on every call, never at module load.
 */
export function isInvolveReconciliationEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.INVOLVE_RECONCILIATION_ENABLED !== 'false';
}
