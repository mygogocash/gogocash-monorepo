/**
 * Why the system, rather than an admin, ended a withdrawal request (#3473).
 *
 * The API stores one of these on a withdrawal beside `status: "rejected"`.
 * `apps/api/src/withdraw/withdraw-rejection-code.ts` is the API runtime copy.
 * Keep the two lists identical and in the same order: the API's contract-parity
 * spec turns drift into a red build. A client must treat a code it does not
 * know as a plain rejection.
 */

export const WITHDRAW_REJECTION_CODES = ["payout_details_expired"] as const;

export type WithdrawRejectionCode = (typeof WITHDRAW_REJECTION_CODES)[number];

export function isWithdrawRejectionCode(
  value: unknown,
): value is WithdrawRejectionCode {
  return (
    typeof value === "string" &&
    (WITHDRAW_REJECTION_CODES as readonly string[]).includes(value)
  );
}
