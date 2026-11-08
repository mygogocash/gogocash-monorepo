import { cutMoney2 } from '@gogocash/contracts';

/**
 * Format a member-notification money amount for `vars.amount` (#3106, #5722).
 *
 * Cut to 2 decimals on the printed digits, never rounded, then pad with
 * `toFixed(2)`. A non-finite amount is sent empty so the copy falls back to
 * "your balance" / "the bonus" instead of a false "0.00".
 *
 * Every money notice that builds `vars.amount` from a number must go through
 * this helper (or an equivalent `cutMoney2(x).toFixed(2)`). The catalog and
 * email layer print the string as sent and never re-cut or re-round it;
 * `notification-money-2decimal.guard.spec.ts` checks the senders.
 */
export function formatNotificationMoneyAmount(amount: number): string {
  return Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '';
}
