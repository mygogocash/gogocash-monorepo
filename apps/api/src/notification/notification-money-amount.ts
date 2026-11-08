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
 * email layer treat the string as opaque and must not re-cut or re-round it.
 */
export function formatNotificationMoneyAmount(amount: number): string {
  return Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '';
}

/**
 * Whether a `vars.amount` string is already safe to embed in copy/email.
 *
 * Accepts the empty fallback, plain cut amounts (`12.34`, `0.29`, `20.00`),
 * and display-grouped samples (`1,250.75`). Rejects more than 2 fraction
 * digits (`12.3456`) and bare integers that never went through the pad
 * (`20` vs `20.00`) are allowed: some older samples omit trailing zeros, and
 * the 2-decimal rule is about not showing extra precision, not about padding.
 */
export function isCutNotificationMoneyAmount(amount: string): boolean {
  const trimmed = amount.trim();
  if (!trimmed) return true;
  // Grouped display form from the admin catalog sample, e.g. "1,290.00".
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(trimmed)) return true;
  // Plain number with at most 2 fraction digits.
  return /^-?\d+(\.\d{1,2})?$/.test(trimmed);
}
