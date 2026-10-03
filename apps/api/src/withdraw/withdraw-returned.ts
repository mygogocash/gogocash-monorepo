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
import { canonicalThaiMobile, isPromptPayBankName } from '@gogocash/contracts';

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

/** One Unicode decimal digit (any script), not only ASCII 0-9. */
const DECIMAL_DIGIT = /\p{Nd}/u;

/**
 * The ASCII digit for a Unicode decimal digit. Unicode assigns every decimal
 * digit set as a contiguous run of ten code points, 0 to 9 in order, so the
 * value is the distance from the start of the run (modulo 10 where runs sit
 * next to each other).
 */
function asciiDigit(char: string): string {
  if (char >= '0' && char <= '9') return char;
  const codePoint = char.codePointAt(0) ?? 0;
  let zero = codePoint;
  while (zero > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(zero - 1))) {
    zero -= 1;
  }
  return String((codePoint - zero) % 10);
}

/**
 * The comparable form of a payout account number: its digits and nothing
 * else. Withdrawal snapshots and saved methods keep what the member typed, so
 * both sides of every comparison go through this. Empty when there is no
 * digit.
 *
 * Fails closed. Compatibility forms fold to ASCII first (NFKC, so full-width
 * digits are digits), then every remaining Unicode decimal digit (Thai,
 * Arabic-Indic and the like, which NFKC leaves alone) becomes its ASCII
 * digit, and only then is every non-digit dropped. So dots, en dashes,
 * slashes, a trailing period or a digit typed on a Thai keyboard cannot make
 * the account a returned transfer named look like a different one and slip
 * past its block. Deliberately not `normalizePayoutDigits`, which keeps
 * unknown characters so input validation can reject them; this compares
 * stored values, where an unexpected character must widen a match, never
 * hide one.
 *
 * Bank accounts compare on exactly these digits. PromptPay phone ids get one
 * more rule, in `isSamePayoutAccount`: never here, because the key alone does
 * not know the rail.
 */
export function payoutAccountKey(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw)
    .normalize('NFKC')
    .replace(/\p{Nd}/gu, asciiDigit)
    .replace(/\D/g, '');
}

/**
 * A payout account as stored: the number and the bank name. The bank name is
 * the only PromptPay discriminator on the wire (`isPromptPayBankName`).
 */
export type PayoutAccountRef = {
  accountNumber: unknown;
  bankName?: unknown;
};

function isPromptPayAccount(account: PayoutAccountRef): boolean {
  return (
    typeof account.bankName === 'string' &&
    isPromptPayBankName(account.bankName)
  );
}

/**
 * Two account keys name the same account: the same digits or, when either
 * side is a PromptPay id, the same Thai mobile. The app saves the 9-digit code
 * a member types ('812345678', CustomerMoneyActionScreen) while a withdrawal
 * can carry the 10-digit mobile ('0812345678'), so PromptPay compares
 * `canonicalThaiMobile` on both sides. Bank accounts never do: a 9-digit bank
 * account and a 10-digit one with a leading 0 are different accounts.
 */
function isSameAccountKey(
  leftKey: string,
  rightKey: string,
  promptPay: boolean,
): boolean {
  if (leftKey === rightKey) return true;
  return (
    promptPay && canonicalThaiMobile(leftKey) === canonicalThaiMobile(rightKey)
  );
}

/** True when both name the same payout account. Blank never matches. */
export function isSamePayoutAccount(
  left: PayoutAccountRef,
  right: PayoutAccountRef,
): boolean {
  const leftKey = payoutAccountKey(left.accountNumber);
  const rightKey = payoutAccountKey(right.accountNumber);
  if (!leftKey || !rightKey) return false;
  return isSameAccountKey(
    leftKey,
    rightKey,
    isPromptPayAccount(left) || isPromptPayAccount(right),
  );
}

/**
 * True when `after` changes the account number of `before`, by the same rule
 * as `isSamePayoutAccount`. Two blank numbers are unchanged.
 */
export function isPayoutAccountNumberChanged(
  before: PayoutAccountRef,
  after: PayoutAccountRef,
): boolean {
  return !isSameAccountKey(
    payoutAccountKey(before.accountNumber),
    payoutAccountKey(after.accountNumber),
    isPromptPayAccount(before) || isPromptPayAccount(after),
  );
}

/** The payout account a withdrawal row's snapshot names. */
export function withdrawRowAccount(row: {
  account_number?: unknown;
  bank_name?: unknown;
}): PayoutAccountRef {
  return { accountNumber: row.account_number, bankName: row.bank_name };
}

type SavedPayoutMethod<TId> = {
  _id: TId;
  account_no?: unknown;
  bank_name?: unknown;
};

function savedMethodAccount(method: {
  account_no?: unknown;
  bank_name?: unknown;
}): PayoutAccountRef {
  return { accountNumber: method.account_no, bankName: method.bank_name };
}

/** The saved methods whose account is one of `accounts`. */
export function payoutMethodIdsForAccounts<TId>(
  methods: ReadonlyArray<SavedPayoutMethod<TId>>,
  accounts: ReadonlyArray<PayoutAccountRef>,
): TId[] {
  return methods
    .filter((method) =>
      accounts.some((account) =>
        isSamePayoutAccount(savedMethodAccount(method), account),
      ),
    )
    .map((method) => method._id);
}

/**
 * An account a payout correction is for, with the account numbers its
 * withdrawal rows stored, as stored.
 */
export type CorrectedPayoutAccount = {
  account: PayoutAccountRef;
  snapshots: ReadonlySet<string>;
};

/**
 * Which saved methods a payout correction rewrites (#3113).
 *
 * `{user_id, account_no}` is unique, so at most ONE saved method takes the
 * corrected number in total. Two methods rewritten to the same number fail
 * with E11000 and take the member's only way to fix a hold or a return with
 * them. That covers one account saved twice ('7777777777' and '777-777-7777':
 * the #1939 digits migration skips those as collisions) and two held rows for
 * different accounts.
 *
 * The account rewritten: the corrected account that already is the new
 * number (a name or bank fix keeps the number, so no other copy is moved onto
 * it), else the first corrected account, in row order, that has a saved
 * method. Within it, the copy already holding the new number, else the copy
 * written exactly like a withdrawal snapshot, else the digits-only copy, else
 * the first one read.
 *
 * Every other matched method keeps its account number, since the unique
 * index covers it, but takes the corrected name, bank and bank code:
 * - `unflagOnly`: its number already is the corrected account, so it is fixed
 *   and loses the returned-transfer flag.
 * - `stayFlagged`: it still holds a number the correction replaced, so it
 *   keeps the flag (when it has one) until the member fixes it.
 *
 * `correctedAccounts` is in row order: held rows first, then returns.
 */
export function planSavedMethodCorrection<TId>(
  methods: ReadonlyArray<SavedPayoutMethod<TId>>,
  correctedAccounts: ReadonlyArray<CorrectedPayoutAccount>,
  nextAccount: PayoutAccountRef,
): { rewrite: TId[]; unflagOnly: TId[]; stayFlagged: TId[] } {
  type Candidate = { id: TId; account: PayoutAccountRef; written: string };
  const claimed = new Set<number>();
  const groups = correctedAccounts.map((corrected) => {
    const group: Candidate[] = [];
    methods.forEach((method, index) => {
      if (claimed.has(index)) return;
      const account = savedMethodAccount(method);
      if (!isSamePayoutAccount(account, corrected.account)) return;
      claimed.add(index);
      group.push({
        id: method._id,
        account,
        written: writtenAccountNumber(method.account_no),
      });
    });
    return { corrected, group };
  });

  const withMethods = groups.filter(({ group }) => group.length > 0);
  const targetGroup =
    withMethods.find(({ corrected }) =>
      isSamePayoutAccount(corrected.account, nextAccount),
    ) ?? withMethods[0];

  const next = writtenAccountNumber(nextAccount.accountNumber);
  let target: Candidate | undefined;
  if (targetGroup) {
    const { corrected, group } = targetGroup;
    const key = payoutAccountKey(corrected.account.accountNumber);
    target =
      group.find((method) => method.written === next) ??
      group.find((method) => corrected.snapshots.has(method.written)) ??
      group.find((method) => method.written === key) ??
      group[0];
  }

  const rewrite: TId[] = [];
  const unflagOnly: TId[] = [];
  const stayFlagged: TId[] = [];
  for (const { group } of withMethods) {
    for (const method of group) {
      if (method === target) rewrite.push(method.id);
      else if (isSamePayoutAccount(method.account, nextAccount)) {
        unflagOnly.push(method.id);
      } else stayFlagged.push(method.id);
    }
  }
  return { rewrite, unflagOnly, stayFlagged };
}

/** An account number as stored, trimmed; empty when there is none. */
export function writtenAccountNumber(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw).trim();
}
