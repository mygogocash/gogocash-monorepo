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

/**
 * #3107 brake for the until-paid part of the nightly Involve re-read: older
 * months that hold an open order that is not exactly `pending`, or an approved
 * order Involve has not yet marked paid, and those waiting approved orders
 * themselves. It stays on unless the variable is exactly `false`. Read on every
 * run, never at module load.
 */
export function isInvolveRereadUntilPaidEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.INVOLVE_REREAD_UNTIL_PAID_ENABLED !== 'false';
}
