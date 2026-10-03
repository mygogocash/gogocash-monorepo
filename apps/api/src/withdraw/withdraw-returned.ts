/**
 * Returned bank transfers (#3113): which rows carry the member's "fix this
 * account" ask, and how a payout account is matched.
 *
 * One home for the rule. The createBankTransfer block, the correction
 * endpoint, the payout-method editor and the admin's method flag all read it,
 * so they cannot disagree about which account a return names or which row
 * has to be fixed.
 */
import { normalizePayoutDigits } from '@gogocash/contracts';
import type { Types } from 'mongoose';

import { WITHDRAW_RETURNED, canonicalWithdrawStatus } from './withdraw-status';

/**
 * A member's returned bank transfers whose fix is still outstanding.
 *
 * Parent rows only (`parent_withdraw_id` null or absent). A MyCashback
 * companion is returned only with its parent and carries no correction ask of
 * its own, so matching it here would leave a row the member can never fix and
 * a block that never lifts. Companions are marked fixed with their parent
 * (`unfixedReturnedCompanionsFilter`).
 */
export function unfixedReturnedTransferFilter(userId: Types.ObjectId) {
  return {
    user_id: userId,
    method: 'bank_transfer',
    status: WITHDRAW_RETURNED,
    return_fixed_at: null,
    parent_withdraw_id: null,
  };
}

/** The JS twin of `unfixedReturnedTransferFilter`, for rows read back. */
export function isUnfixedReturnedParent(row: {
  status?: unknown;
  return_fixed_at?: unknown;
  parent_withdraw_id?: unknown;
}): boolean {
  return (
    canonicalWithdrawStatus(row.status) === WITHDRAW_RETURNED &&
    row.return_fixed_at == null &&
    row.parent_withdraw_id == null
  );
}

/** The MyCashback companions of these returned parents not yet marked fixed. */
export function unfixedReturnedCompanionsFilter(
  userId: Types.ObjectId,
  parentIds: readonly Types.ObjectId[],
) {
  return {
    user_id: userId,
    status: WITHDRAW_RETURNED,
    return_fixed_at: null,
    parent_withdraw_id: { $in: [...parentIds] },
  };
}

/**
 * The comparable form of a payout account number: what the member typed,
 * without the spaces and dashes a person adds. Withdrawal snapshots and saved
 * methods keep the typed value, so both sides of every comparison go through
 * this. Empty when there is no number.
 */
export function payoutAccountKey(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return normalizePayoutDigits(String(raw).trim());
}

/** True when both numbers name the same payout account. Blank never matches. */
export function isSamePayoutAccount(left: unknown, right: unknown): boolean {
  const key = payoutAccountKey(left);
  return key !== '' && key === payoutAccountKey(right);
}

/** The saved methods whose account is one of `accountKeys`. */
export function payoutMethodIdsForAccounts<T extends { _id: unknown }>(
  methods: ReadonlyArray<T & { account_no?: unknown }>,
  accountKeys: ReadonlySet<string>,
): Array<T['_id']> {
  return methods
    .filter((method) => {
      const key = payoutAccountKey(method.account_no);
      return key !== '' && accountKeys.has(key);
    })
    .map((method) => method._id);
}
