/**
 * Returned bank transfers (#3113): which rows carry the member's "fix this
 * account" ask, and how a payout account is matched.
 *
 * One home for the rule. The createBankTransfer block, the correction
 * endpoint, the payout-method editor and the admin's method flag all read it,
 * so they cannot disagree about which account a return names or which row
 * has to be fixed.
 */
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
 * The comparable form of a payout account number: its digits and nothing
 * else. Withdrawal snapshots and saved methods keep what the member typed, so
 * both sides of every comparison go through this. Empty when there is no
 * digit.
 *
 * Fails closed. Compatibility forms fold to ASCII first (NFKC, so full-width
 * digits are digits), then every non-digit is dropped, so dots, en dashes,
 * slashes or a trailing period cannot make the account a returned transfer
 * named look like a different one and slip past its block. Deliberately not
 * `normalizePayoutDigits`, which keeps unknown characters so input validation
 * can reject them; this compares stored values, where an unexpected
 * character must widen a match, never hide one.
 *
 * PromptPay ids are digit strings too and go through the same rule. The API
 * stores them as the client sent them (the app already sends the canonical
 * 10-digit mobile), so no 9-to-10-digit rewrite happens here: that would make
 * a 9-digit bank account and a 10-digit one with a leading 0 the same account.
 */
export function payoutAccountKey(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw).normalize('NFKC').replace(/\D/g, '');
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

/**
 * Which saved methods a payout correction rewrites (#3113), per account.
 *
 * A member can hold the same account twice ('7777777777' and '777-777-7777':
 * the #1939 digits migration skips those as collisions). Both match the
 * corrected account, but `{user_id, account_no}` is unique, so writing the new
 * number onto both fails the member's only way to fix a return. Per account
 * exactly one method takes the corrected identifiers; the other copies only
 * lose the returned-transfer flag and keep their number.
 *
 * The one rewritten, in order: the copy already holding the new number (a
 * name or bank fix that keeps the number, so no other copy is moved onto it),
 * the copy whose number is written exactly like the withdrawal's snapshot,
 * the digits-only copy, else the first one read.
 *
 * `snapshotsByAccount` maps each corrected account's key to the account
 * numbers its withdrawal rows stored, as stored.
 */
export function planSavedMethodCorrection<TId>(
  methods: ReadonlyArray<{ _id: TId; account_no?: unknown }>,
  snapshotsByAccount: ReadonlyMap<string, ReadonlySet<string>>,
  nextAccountNumber: string,
): { rewrite: TId[]; unflagOnly: TId[] } {
  const groups = new Map<string, Array<{ id: TId; written: string }>>();
  for (const method of methods) {
    const key = payoutAccountKey(method.account_no);
    if (!key || !snapshotsByAccount.has(key)) continue;
    const group = groups.get(key) ?? [];
    group.push({
      id: method._id,
      written: writtenAccountNumber(method.account_no),
    });
    groups.set(key, group);
  }
  const next = nextAccountNumber.trim();
  const rewrite: TId[] = [];
  const unflagOnly: TId[] = [];
  for (const [key, group] of groups) {
    const snapshots = snapshotsByAccount.get(key) ?? new Set<string>();
    const target =
      group.find((method) => method.written === next) ??
      group.find((method) => snapshots.has(method.written)) ??
      group.find((method) => method.written === key) ??
      group[0];
    for (const method of group) {
      (method === target ? rewrite : unflagOnly).push(method.id);
    }
  }
  return { rewrite, unflagOnly };
}

/** An account number as stored, trimmed; empty when there is none. */
export function writtenAccountNumber(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw).trim();
}
