/**
 * Gate for LEGACY in-process scheduled jobs (@Cron/@Interval/@Timeout).
 *
 * During the Railway beta/cutover two API instances share one database and
 * these jobs have no distributed lock, so exactly one stack may run them:
 * the other sets CRON_ENABLED=false. Only the literal string 'false'
 * disables (same exact-match idiom as POSTHOG_ENABLED).
 *
 * Quest task-v2 jobs must NOT use this gate — they are governed solely by
 * QUEST_TASK_V2_ENABLED and owned by whichever stack has v2 enabled. The
 * legacy-cron-gate.sweep spec enforces both sides of this split.
 *
 * Scheduler lock (#6357): when SCHEDULER_LOCK_ENABLED is exactly `1`, the gate
 * ALSO requires that this process holds the scheduler lock right now. With the
 * switch unset, or set to anything else, the answer is the one above and the
 * lock is never consulted. The lock service registers itself here when it
 * starts (this file cannot import it: the service reads the gate).
 */

/** The opt-in switch: only the literal `1` turns the lock on. */
export function isSchedulerLockEnabled(
  raw: string | undefined = process.env.SCHEDULER_LOCK_ENABLED,
): boolean {
  return raw === '1';
}

let lockHolder: (() => boolean) | null = null;

/**
 * Tell the gate how to ask "does this process hold the lock?". Returns a
 * function that removes THIS holder only, so a later registrant is not undone.
 * `null` clears it (tests).
 */
export function registerSchedulerLockHolder(
  holder: (() => boolean) | null,
): () => void {
  lockHolder = holder;
  return () => {
    if (lockHolder === holder) lockHolder = null;
  };
}

/** What CRON_ENABLED alone says. The lock service starts on this, never on the lock. */
export function isLegacyCronConfigured(
  raw: string | undefined = process.env.CRON_ENABLED,
): boolean {
  return raw !== 'false';
}

export function isLegacyCronEnabled(
  raw: string | undefined = process.env.CRON_ENABLED,
): boolean {
  if (!isLegacyCronConfigured(raw)) return false;
  if (!isSchedulerLockEnabled()) return true;
  // Switch on: no registered lock service, or one that throws, is "not held".
  try {
    return lockHolder?.() === true;
  } catch {
    return false;
  }
}
