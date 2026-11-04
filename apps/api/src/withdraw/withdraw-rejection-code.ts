/**
 * Why the system, rather than an admin, ended a withdrawal request (#3473).
 *
 * Stored on `withdraws.rejection_code` beside `status: 'rejected'`. Only the
 * payout-details expiry job writes it. It is never in an admin request body, so
 * an admin cannot fabricate one.
 *
 * `packages/contracts/src/withdraw-rejection-code.ts` is the copy the apps read.
 * Keep the two lists identical and in the same order.
 * `withdraw-rejection-code.contract-parity.spec.ts` turns drift into a red build.
 */

export const WITHDRAW_REJECTION_CODES = ['payout_details_expired'] as const;

export type WithdrawRejectionCode = (typeof WITHDRAW_REJECTION_CODES)[number];

/** A request whose bank details were not updated within the deadline. */
export const PAYOUT_DETAILS_EXPIRED_REJECTION_CODE: WithdrawRejectionCode =
  'payout_details_expired';

export function isWithdrawRejectionCode(
  value: unknown,
): value is WithdrawRejectionCode {
  return (
    typeof value === 'string' &&
    (WITHDRAW_REJECTION_CODES as readonly string[]).includes(value)
  );
}
