import { resolvePaidOnlyWithdrawFrom } from 'src/common/confirmed-conversion';

/**
 * #3107 (founder decision, 29 Oct 2026, option A): how long the wallet and
 * withdraw notice of the paid-only rule stays up after the cut-over. One
 * Involve payment term: the first orders approved after the cut-over wait
 * about 45 days for the partner's payment, so a member who sees one still
 * Pending can still read why. The server decides, so changing it needs an API
 * deploy and no app update.
 */
const PAID_ONLY_NOTICE_DAYS_AFTER_CUTOVER = 45;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `POST /withdraw/check` for the member, plus `paidOnlyWithdrawFrom`: the
 * paid-only cut-over (`PAID_ONLY_WITHDRAW_FROM`) as a UTC ISO instant, which
 * the app's wallet and withdraw screens announce in the member's language.
 * Sent from the moment the switch is validly set until 45 days after the
 * cut-over. Unset, blank, invalid, or after that window, the same answer
 * object comes back with no new key, exactly as before. Old app builds rebuild
 * this answer from the keys they know and never see the new one.
 */
export function withPaidOnlyNotice<T extends object>(
  result: T,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env,
): T | (T & { paidOnlyWithdrawFrom: string }) {
  const from = resolvePaidOnlyWithdrawFrom(env);
  if (!from) return result;
  const noticeEndsAt =
    from.getTime() + PAID_ONLY_NOTICE_DAYS_AFTER_CUTOVER * DAY_MS;
  if (now.getTime() >= noticeEndsAt) return result;
  return { ...result, paidOnlyWithdrawFrom: from.toISOString() };
}
