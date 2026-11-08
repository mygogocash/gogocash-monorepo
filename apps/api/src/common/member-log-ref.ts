/**
 * P-L3 (#5862): how a log line names a member: the last 6 characters of the
 * member id. Support can match it to a member; the whole id never reaches the
 * logs, which leave the API (Railway, the PostHog log export) and outlive the
 * account they name. The same tail as `closureUserRef`
 * (account-closure-payout.service.ts) and the `userRef` the withdrawal ops
 * alerts carry.
 */
export function memberLogRef(id: unknown): string {
  return String(id ?? '').slice(-6);
}
