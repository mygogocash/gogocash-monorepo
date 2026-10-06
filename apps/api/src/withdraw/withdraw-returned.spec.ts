import { Types } from 'mongoose';

import {
  isPayoutAccountNumberChanged,
  isPlainPayoutAccountNumber,
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  payoutMethodIdsForAccounts,
  planSavedMethodCorrection,
  unfixedReturnedCompanionsFilter,
  unfixedReturnedTransferFilter,
} from './withdraw-returned';

const bank = (accountNumber: unknown) => ({ accountNumber, bankName: 'KBANK' });
const promptPay = (accountNumber: unknown) => ({
  accountNumber,
  bankName: 'PromptPay (Phone)',
});

describe('withdraw-returned (#3113)', () => {
  it('payoutAccountKey > given separators a person types > then only they are dropped', () => {
    expect(payoutAccountKey(' 123-4-56789 0 ')).toBe('1234567890');
    expect(payoutAccountKey('1234567890')).toBe('1234567890');
    expect(payoutAccountKey(undefined)).toBe('');
    expect(payoutAccountKey(null)).toBe('');
  });

  // Fail closed: anything that is not a digit is a separator, so no way of
  // writing the same account makes it look like another one.
  it.each([
    ['dots', '123.456.7890'],
    ['a trailing dot', '1234567890.'],
    ['en dashes', '123\u2013456\u20137890'],
    [
      'full-width digits',
      '\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18\uFF19\uFF10',
    ],
    ['a slash and brackets', '(123) 456/7890'],
    [
      'Thai digits',
      '\u0E51\u0E52\u0E53\u0E54\u0E55\u0E56\u0E57\u0E58\u0E59\u0E50',
    ],
    ['one Thai digit', '123456789\u0E50'],
    [
      'Arabic-Indic digits',
      '\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669\u0660',
    ],
    [
      'Extended Arabic-Indic digits',
      '\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9\u06F0',
    ],
    [
      'Devanagari digits',
      '\u0967\u0968\u0969\u096A\u096B\u096C\u096D\u096E\u096F\u0966',
    ],
  ])(
    'payoutAccountKey > given the account written with %s > then it is the same account as its digits',
    (_label, written) => {
      expect(payoutAccountKey(written)).toBe('1234567890');
      expect(isSamePayoutAccount(bank(written), bank('1234567890'))).toBe(true);
    },
  );

  // Fail closed: a decimal digit from any script is that digit, never a
  // separator, or '001234567\u0E58' (Thai 8) would key as 001234567.
  it('payoutAccountKey > given a Unicode decimal digit > then it becomes its ASCII digit before anything is dropped', () => {
    expect(payoutAccountKey('001234567\u0E58')).toBe('0012345678');
    expect(payoutAccountKey('\u0E50\u0E58-\u0E51')).toBe('081');
  });

  it('payoutAccountKey > given no digits at all > then it is blank and matches nothing', () => {
    expect(payoutAccountKey('n/a')).toBe('');
    expect(isSamePayoutAccount(bank('n/a'), bank('N/A'))).toBe(false);
  });

  it('isSamePayoutAccount > given the same digits with and without separators > then it is one account; blank never matches', () => {
    expect(isSamePayoutAccount(bank('123-4-56789-0'), bank('1234567890'))).toBe(
      true,
    );
    expect(isSamePayoutAccount(bank('1234567890'), bank('123 4567 890'))).toBe(
      true,
    );
    expect(isSamePayoutAccount(bank('1234567890'), bank('1234567891'))).toBe(
      false,
    );
    expect(isSamePayoutAccount(bank(''), bank(''))).toBe(false);
    expect(isSamePayoutAccount(bank(undefined), bank(undefined))).toBe(false);
  });

  // The app saves the 9-digit code a member types for a PromptPay phone
  // (CustomerMoneyActionScreen), and a withdrawal can carry the 10-digit
  // mobile. Same phone when either side is PromptPay; bank accounts stay
  // digits-only.
  it('isSamePayoutAccount > given a PromptPay phone with and without its leading 0 > then it is one account', () => {
    expect(
      isSamePayoutAccount(promptPay('812345678'), promptPay('0812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('081-234-5678'), promptPay('812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(bank('812345678'), promptPay('0812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('812345678'), promptPay('0812345679')),
    ).toBe(false);
    expect(isSamePayoutAccount(promptPay(''), promptPay('0'))).toBe(false);
  });

  // A PromptPay phone can also be written the international way: +66 and the
  // nine digits after the trunk 0.
  it('isSamePayoutAccount > given a PromptPay phone written with +66 > then it is the same phone as the mobile and the 9-digit code', () => {
    expect(
      isSamePayoutAccount(promptPay('+66812345678'), promptPay('0812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('+66 81 234 5678'), promptPay('812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('66812345678'), bank('0812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('+66812345678'), promptPay('0812345679')),
    ).toBe(false);
    expect(
      isPayoutAccountNumberChanged(
        promptPay('0812345678'),
        promptPay('+66812345678'),
      ),
    ).toBe(false);
  });

  // The same +66 phone keeps its trunk 0 ('+66 0812345678') or uses the 00
  // international prefix ('0066812345678'); both fold to the 10-digit mobile.
  it('isSamePayoutAccount > given a PromptPay phone as +660… or 0066… > then it is still the same phone', () => {
    expect(
      isSamePayoutAccount(promptPay('+660812345678'), promptPay('0812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('0066812345678'), promptPay('812345678')),
    ).toBe(true);
    expect(
      isSamePayoutAccount(promptPay('0066812345678'), promptPay('0812345679')),
    ).toBe(false);
    // A bank account never takes the phone rule.
    expect(isSamePayoutAccount(bank('0066812345678'), bank('0812345678'))).toBe(
      false,
    );
  });

  it('isSamePayoutAccount > given two bank accounts and one starts with 66 > then the +66 phone rule never applies', () => {
    expect(isSamePayoutAccount(bank('66812345678'), bank('0812345678'))).toBe(
      false,
    );
  });

  it.each([
    ['ASCII digits', '0812345678'],
    ['spaces and dashes', '081-234 5678'],
    ['dots and a slash', '081.234/5678'],
    ['Thai digits', '\u0E50\u0E58\u0E51\u0E52'],
    ['full-width digits', '\uFF10\uFF18\uFF11\uFF12'],
    ['a leading +66', '+66 81 234 5678'],
  ])(
    'isPlainPayoutAccountNumber > given %s > then every character is a digit or a separator',
    (_label, written) => {
      expect(isPlainPayoutAccountNumber(written)).toBe(true);
    },
  );

  // Fail closed: a letter that looks like a digit is dropped by the account
  // key, so 'O012345678' would key as another account than '0012345678'.
  it.each([
    ['a capital O for a zero', 'O012345678'],
    ['a lower-case l for a one', 'l234567890'],
    ['a plus that is not a leading +66', '001+2345678'],
    ['another country code', '+1 2345678'],
    ['brackets', '(001) 234 5678'],
    ['an en dash', '001\u20132345678'],
    ['nothing', ''],
  ])(
    'isPlainPayoutAccountNumber > given %s > then it is not plain',
    (_label, written) => {
      expect(isPlainPayoutAccountNumber(written)).toBe(false);
    },
  );

  it('isSamePayoutAccount > given two bank accounts that differ only by a leading 0 > then they are different accounts', () => {
    expect(isSamePayoutAccount(bank('812345678'), bank('0812345678'))).toBe(
      false,
    );
    expect(
      isSamePayoutAccount(
        { accountNumber: '812345678' },
        { accountNumber: '0812345678' },
      ),
    ).toBe(false);
  });

  it('isPayoutAccountNumberChanged > is the inverse of the same-account rule, and two blanks are unchanged', () => {
    expect(
      isPayoutAccountNumberChanged(
        promptPay('812345678'),
        promptPay('0812345678'),
      ),
    ).toBe(false);
    expect(
      isPayoutAccountNumberChanged(bank('812345678'), bank('0812345678')),
    ).toBe(true);
    expect(
      isPayoutAccountNumberChanged(bank('000-000-0001'), bank('0000000001')),
    ).toBe(false);
    expect(isPayoutAccountNumberChanged(bank(''), bank(''))).toBe(false);
    expect(isPayoutAccountNumberChanged(bank(''), bank('1234'))).toBe(true);
  });

  it('unfixedReturnedTransferFilter > then it reads unfixed returned bank transfers, parent rows only', () => {
    const userId = new Types.ObjectId();

    expect(unfixedReturnedTransferFilter(userId)).toEqual({
      user_id: userId,
      method: 'bank_transfer',
      status: 'returned',
      return_fixed_at: null,
      parent_withdraw_id: null,
    });
  });

  it('isUnfixedReturnedParent > given a companion, a fixed return or another status > then false', () => {
    const base = { status: 'returned', return_fixed_at: null };

    expect(isUnfixedReturnedParent(base)).toBe(true);
    expect(isUnfixedReturnedParent({ ...base, status: ' Returned ' })).toBe(
      true,
    );
    expect(
      isUnfixedReturnedParent({
        ...base,
        parent_withdraw_id: new Types.ObjectId(),
      }),
    ).toBe(false);
    expect(
      isUnfixedReturnedParent({ ...base, return_fixed_at: new Date() }),
    ).toBe(false);
    expect(isUnfixedReturnedParent({ ...base, status: 'rejected' })).toBe(
      false,
    );
  });

  it('unfixedReturnedCompanionsFilter > then it names the unfixed companions of exactly these parents', () => {
    const userId = new Types.ObjectId();
    const parentId = new Types.ObjectId();

    expect(unfixedReturnedCompanionsFilter(userId, [parentId])).toEqual({
      user_id: userId,
      status: 'returned',
      return_fixed_at: null,
      parent_withdraw_id: { $in: [parentId] },
    });
  });

  it('payoutMethodIdsForAccounts > given saved methods > then only those holding one of the accounts, by digits', () => {
    const dashed = new Types.ObjectId();
    const plain = new Types.ObjectId();
    const other = new Types.ObjectId();

    expect(
      payoutMethodIdsForAccounts(
        [
          { _id: dashed, account_no: '123-456-7890' },
          { _id: plain, account_no: '1234567890' },
          { _id: other, account_no: '5555555555' },
          { _id: new Types.ObjectId(), account_no: '' },
        ],
        [bank('1234567890')],
      ),
    ).toEqual([dashed, plain]);
  });

  it('payoutMethodIdsForAccounts > given a PromptPay phone > then the method saved as the 9-digit code is that phone; a bank account is not', () => {
    const nineDigit = new Types.ObjectId();

    expect(
      payoutMethodIdsForAccounts(
        [
          {
            _id: nineDigit,
            account_no: '812345678',
            bank_name: 'PromptPay (Phone)',
          },
          {
            _id: new Types.ObjectId(),
            account_no: '0812345679',
            bank_name: 'PromptPay (Phone)',
          },
        ],
        [promptPay('0812345678')],
      ),
    ).toEqual([nineDigit]);
    expect(
      payoutMethodIdsForAccounts(
        [{ _id: nineDigit, account_no: '812345678', bank_name: 'KBANK' }],
        [bank('0812345678')],
      ),
    ).toEqual([]);
  });

  const corrected = (accountNumber: string, snapshots: string[]) => ({
    account: bank(accountNumber),
    snapshots: new Set(snapshots),
  });

  // `{user_id, account_no}` is unique: one method in total takes the number.
  it('planSavedMethodCorrection > given two corrected accounts each saved twice > then ONE method in total is rewritten; the rest keep their numbers', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'a-plain', account_no: '1111111111' },
        { _id: 'a-dashed', account_no: '111-111-1111' },
        { _id: 'b-spaced', account_no: '222 222 2222' },
        { _id: 'b-dotted', account_no: '222.222.2222' },
        { _id: 'c-other', account_no: '3333333333' },
        { _id: 'blank', account_no: '' },
      ],
      [
        corrected('111-111-1111', ['111-111-1111']),
        corrected('2222222222', ['2222222222']),
      ],
      bank('9999999999'),
    );

    // The first row's account; within it, the copy written like the snapshot.
    // Every other copy still holds a number the correction replaced.
    expect(plan).toEqual({
      rewrite: ['a-dashed'],
      unflagOnly: [],
      stayFlagged: ['a-plain', 'b-spaced', 'b-dotted'],
    });
  });

  it('planSavedMethodCorrection > given the new number is the second corrected account > then that account is the one rewritten', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'a', account_no: '1111111111' },
        { _id: 'b-dashed', account_no: '222-222-2222' },
        { _id: 'b-plain', account_no: '2222222222' },
      ],
      [
        corrected('1111111111', ['1111111111']),
        corrected('222-222-2222', ['222-222-2222']),
      ],
      bank('2222222222'),
    );

    expect(plan).toEqual({
      rewrite: ['b-plain'],
      unflagOnly: ['b-dashed'],
      stayFlagged: ['a'],
    });
  });

  it('planSavedMethodCorrection > given the first corrected account has no saved method > then the next one that has is rewritten', () => {
    const plan = planSavedMethodCorrection(
      [{ _id: 'b', account_no: '2222222222' }],
      [
        corrected('1111111111', ['1111111111']),
        corrected('2222222222', ['2222222222']),
      ],
      bank('9999999999'),
    );

    expect(plan).toEqual({ rewrite: ['b'], unflagOnly: [], stayFlagged: [] });
  });

  it('planSavedMethodCorrection > given a fix that keeps the number > then the copy already holding it is rewritten and the other copy is fixed too', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'dashed', account_no: '111-111-1111' },
        { _id: 'plain', account_no: '1111111111' },
      ],
      [corrected('111-111-1111', ['111-111-1111'])],
      bank('1111111111'),
    );

    expect(plan).toEqual({
      rewrite: ['plain'],
      unflagOnly: ['dashed'],
      stayFlagged: [],
    });
  });

  // `{user_id, account_no}` is unique. When the member already saved the
  // corrected account as another method, moving a corrected copy onto it
  // fails (WITHDRAW_METHOD_DUPLICATE) and blocks the fix, so nothing moves:
  // the method already holding the account is the fixed one.
  it('planSavedMethodCorrection > given the new number is already saved as another method > then nothing is rewritten; that method is fixed and the corrected copies keep their numbers', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'a-plain', account_no: '1111111111' },
        { _id: 'a-dashed', account_no: '111-111-1111' },
        { _id: 'saved-new', account_no: '999-999-9999' },
        { _id: 'other', account_no: '3333333333' },
      ],
      [corrected('1111111111', ['1111111111'])],
      bank('9999999999'),
    );

    expect(plan).toEqual({
      rewrite: [],
      unflagOnly: ['saved-new'],
      stayFlagged: ['a-plain', 'a-dashed'],
    });
  });

  it('planSavedMethodCorrection > given the new PromptPay phone is already saved as the 9-digit code > then nothing is rewritten and that method is fixed', () => {
    const plan = planSavedMethodCorrection(
      [
        {
          _id: 'returned',
          account_no: '0812345678',
          bank_name: 'PromptPay (Phone)',
        },
        {
          _id: 'saved-new',
          account_no: '898765432',
          bank_name: 'PromptPay (Phone)',
        },
      ],
      [
        {
          account: promptPay('0812345678'),
          snapshots: new Set(['0812345678']),
        },
      ],
      promptPay('0898765432'),
    );

    expect(plan).toEqual({
      rewrite: [],
      unflagOnly: ['saved-new'],
      stayFlagged: ['returned'],
    });
  });

  it('planSavedMethodCorrection > given a returned PromptPay phone saved as the 9-digit code > then that method is rewritten', () => {
    const plan = planSavedMethodCorrection(
      [
        {
          _id: 'nine-digit',
          account_no: '812345678',
          bank_name: 'PromptPay (Phone)',
        },
        {
          _id: 'other-phone',
          account_no: '0812345679',
          bank_name: 'PromptPay (Phone)',
        },
      ],
      [
        {
          account: promptPay('0812345678'),
          snapshots: new Set(['0812345678']),
        },
      ],
      promptPay('0898765432'),
    );

    expect(plan).toEqual({
      rewrite: ['nine-digit'],
      unflagOnly: [],
      stayFlagged: [],
    });
  });
});
