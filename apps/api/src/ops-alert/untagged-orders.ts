/**
 * #3130 slice C — what counts as an untagged order, and the two settings of
 * its weekly alert. Dependency-free so it is unit-testable without Nest.
 *
 * An untagged order is a partner order that names no member: the row has no
 * `user_id`, and its `aff_sub1` is not a valid `user_id:<24-hex>` tag. Empty,
 * the guest sentinel, the Jan/Feb 2026 phone-style tags and every other
 * malformed value all count, because each one is an order the partner pays
 * GoGoCash for and no member is credited with.
 */

/**
 * The member tag, as `parseUserIdFromAffSub1` reads it (trimmed, 24 hex).
 * A second copy because a Mongo filter cannot call that function;
 * `untagged-orders.spec.ts` keeps the two in step.
 */
export const MEMBER_TAG_PATTERN = /^\s*user_id:[0-9a-fA-F]{24}\s*$/;

/** Conversion rows with no member: no `user_id` and no valid tag. */
export const UNTAGGED_ORDER_MATCH = {
  user_id: null,
  aff_sub1: { $not: MEMBER_TAG_PATTERN },
} as const;

/**
 * Kill switch for the untagged-order alert email.
 *
 * OPT-IN, the `OPS_DAILY_REPORT_ENABLED` idiom: only the literal `true`
 * (trimmed, any case) sends, so a missing or mistyped variable never starts a
 * new email. It sits on top of `CRON_ENABLED`, which picks the stack that owns
 * the crons. The admin page reads the counts whatever this says.
 *
 * Read by two processes: the worker's cron (to send) and the API's admin page
 * (to show "Alert email: on/off" and the level). Set this and
 * `UNTAGGED_ORDER_WEEKLY_THRESHOLD` on gogocash-api and gogocash-worker
 * together, or the page reports the API's values, not the sender's.
 */
const UNTAGGED_ORDER_ALERT_ENABLED_ENV = 'UNTAGGED_ORDER_ALERT_ENABLED';

/**
 * The alert level: a shop with at least this many untagged orders in one
 * Bangkok ISO week is listed in the alert. Owner example 2026-10-02: 5.
 */
export const UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV =
  'UNTAGGED_ORDER_WEEKLY_THRESHOLD';

const DEFAULT_WEEKLY_THRESHOLD = 5;
const POSITIVE_INTEGER = /^[1-9]\d*$/;

export function isUntaggedOrderAlertEnabled(
  raw: string | undefined = process.env[UNTAGGED_ORDER_ALERT_ENABLED_ENV],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

/**
 * Unset or blank is the default without a warning. Anything but a positive
 * whole number is the default with `fallback`, so the caller can log that the
 * setting is wrong (never its value). An alert level, not a brake, so a bad
 * value never stops the count.
 */
export function resolveUntaggedOrderWeeklyThreshold(
  env: NodeJS.Dict<string> = process.env,
): { threshold: number; fallback: boolean } {
  const raw = env[UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV]?.trim() ?? '';
  if (raw === '') {
    return { threshold: DEFAULT_WEEKLY_THRESHOLD, fallback: false };
  }
  const threshold = Number(raw);
  if (!POSITIVE_INTEGER.test(raw) || !Number.isSafeInteger(threshold)) {
    return { threshold: DEFAULT_WEEKLY_THRESHOLD, fallback: true };
  }
  return { threshold, fallback: false };
}
