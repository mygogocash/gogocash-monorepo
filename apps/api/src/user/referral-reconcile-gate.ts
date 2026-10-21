/**
 * Whether the nightly reconciler runs, and whether it is allowed to write.
 *
 * Three states rather than two, because this job decides who earns from whom
 * and deploying it must not be the same act as turning it on. The owner's
 * standing rule for this work was "build it, not launch it"; a cron that starts
 * crediting members the moment it ships is a launch nobody approved.
 *
 *  - `off`   this stack does not own scheduled work. (Whether the funnel it
 *            reads is being filled is no longer a question: invitation
 *            tracking is always on since #3101.)
 *  - `dry`   the default. It does the whole read and reports what it WOULD
 *            credit. Somebody sees real numbers before any money moves.
 *  - `apply` it writes.
 *
 * Only the literal word turns writing on, the same idiom every money-adjacent
 * switch in this repo uses — a typo, a `1`, or a stray quote falls back to
 * reporting rather than to writing.
 */

export type ReferralReconcileMode = 'off' | 'dry' | 'apply';

export function referralReconcileMode(input: {
  cronEnabled: boolean;
  apply?: string;
}): ReferralReconcileMode {
  if (!input.cronEnabled) return 'off';
  return input.apply?.trim().toLowerCase() === 'true' ? 'apply' : 'dry';
}
