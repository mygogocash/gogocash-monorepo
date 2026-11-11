import mongoose from 'mongoose';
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
    parent_withdraw_id: mongoose.trusted({ $in: [...parentIds] }),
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
 * Every character a person types into an account number besides its digits:
 * whitespace, '-', '.' and '/', after one optional leading '+66'.
 */
const PLAIN_ACCOUNT_NUMBER = /^(?:\+66)?[\p{Nd}\s./-]*$/u;

/**
 * True when every character of `raw` is a decimal digit (any script, after
 * NFKC, the same folding `payoutAccountKey` applies) or a separator a person
 * types, with at most a leading '+66', and there is at least one digit.
 *
 * `payoutAccountKey` drops every other character, so a letter that looks like
 * a digit ('O' for 0, 'l' for 1) makes the account a returned transfer named
 * key as a different one. createBankTransfer refuses a number that is not
 * plain while a return is outstanding (fail closed) rather than guess.
 */
export function isPlainPayoutAccountNumber(raw: string): boolean {
  const folded = raw.normalize('NFKC').trim();
  return PLAIN_ACCOUNT_NUMBER.test(folded) && DECIMAL_DIGIT.test(folded);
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
 * A PromptPay phone key as the 10-digit Thai mobile. The international form
 * ('+66 81 234 5678', keyed '66812345678') drops the trunk 0, so an 11-digit
 * key starting 66 is '0' and its last nine digits; anything else goes through
 * `canonicalThaiMobile` (the 9-digit code gains its leading 0).
 */
function promptPayPhoneKey(key: string): string {
  // +66 then the nine digits after the trunk 0, with or without that 0 kept
  // ('+66812345678', '+660812345678'), or the 00 international prefix
  // ('0066812345678'). A 13-digit Thai citizen or tax id never starts with 0,
  // so the 0066 form cannot collide with one.
  if (key.length === 11 && key.startsWith('66')) return `0${key.slice(2)}`;
  if (key.length === 12 && key.startsWith('660')) return `0${key.slice(3)}`;
  if (key.length === 13 && key.startsWith('0066')) return `0${key.slice(4)}`;
  return canonicalThaiMobile(key);
}

/**
 * Two account keys name the same account: the same digits or, when either
 * side is a PromptPay id, the same Thai mobile. The app saves the 9-digit code
 * a member types ('812345678', CustomerMoneyActionScreen) while a withdrawal
 * can carry the 10-digit mobile ('0812345678') or the +66 form, so PromptPay
 * compares `promptPayPhoneKey` on both sides. Bank accounts never do: a
 * 9-digit bank account and a 10-digit one with a leading 0 are different
 * accounts, and so are an 11-digit one starting 66 and that 10-digit one.
 */
function isSameAccountKey(
  leftKey: string,
  rightKey: string,
  promptPay: boolean,
): boolean {
  if (leftKey === rightKey) return true;
  return (
    promptPay && promptPayPhoneKey(leftKey) === promptPayPhoneKey(rightKey)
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
 * the #1939 digits migration skips those as collisions), two held rows for
 * different accounts, and a new number the member already saved as another
 * method.
 *
 * When a method outside the corrected accounts already holds the new number,
 * nothing is rewritten: that method is the fixed one (`unflagOnly`), and the
 * corrected accounts' copies keep their numbers (`stayFlagged`).
 *
 * Otherwise the account rewritten is the corrected account that already is
 * the new number (a name or bank fix keeps the number, so no other copy is
 * moved onto it), else the first corrected account, in row order, that has a
 * saved method. Within it, the copy already holding the new number, else the
 * copy written exactly like a withdrawal snapshot, else the digits-only copy,
 * else the first one read.
 *
 * Every other matched method keeps its account number, since the unique
 * index covers it:
 * - `unflagOnly`: its number already is the corrected account, so it takes
 *   the corrected name, bank and bank code and loses the returned-transfer
 *   flag.
 * - `stayFlagged`: it still holds a number the correction replaced, so it is
 *   left exactly as it is, flag included, until the member fixes it. The
 *   corrected name and bank are never written next to a number they were not
 *   given for.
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

  // A method outside the corrected accounts already holding the new number:
  // moving a corrected copy onto it would break the unique index.
  const holders = methods.filter(
    (method, index) =>
      !claimed.has(index) &&
      isSamePayoutAccount(savedMethodAccount(method), nextAccount),
  );

  const withMethods = groups.filter(({ group }) => group.length > 0);
  const targetGroup =
    holders.length > 0
      ? undefined
      : (withMethods.find(({ corrected }) =>
          isSamePayoutAccount(corrected.account, nextAccount),
        ) ?? withMethods[0]);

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
  const unflagOnly: TId[] = holders.map((method) => method._id);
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
