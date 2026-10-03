import { Types } from 'mongoose';

import {
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  payoutMethodIdsForAccounts,
  planSavedMethodCorrection,
  unfixedReturnedCompanionsFilter,
  unfixedReturnedTransferFilter,
} from './withdraw-returned';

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
  ])(
    'payoutAccountKey > given the account written with %s > then it is the same account as its digits',
    (_label, written) => {
      expect(payoutAccountKey(written)).toBe('1234567890');
      expect(isSamePayoutAccount(written, '1234567890')).toBe(true);
    },
  );

  it('payoutAccountKey > given no digits at all > then it is blank and matches nothing', () => {
    expect(payoutAccountKey('n/a')).toBe('');
    expect(isSamePayoutAccount('n/a', 'N/A')).toBe(false);
  });

  it('isSamePayoutAccount > given the same digits with and without separators > then it is one account; blank never matches', () => {
    expect(isSamePayoutAccount('123-4-56789-0', '1234567890')).toBe(true);
    expect(isSamePayoutAccount('1234567890', '123 4567 890')).toBe(true);
    expect(isSamePayoutAccount('1234567890', '1234567891')).toBe(false);
    expect(isSamePayoutAccount('', '')).toBe(false);
    expect(isSamePayoutAccount(undefined, undefined)).toBe(false);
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
        new Set(['1234567890']),
      ),
    ).toEqual([dashed, plain]);
  });

  it('planSavedMethodCorrection > given each corrected account saved more than once > then one method per account is rewritten and the copies are only unflagged', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'a-plain', account_no: '1111111111' },
        { _id: 'a-dashed', account_no: '111-111-1111' },
        { _id: 'b-spaced', account_no: '222 222 2222' },
        { _id: 'b-dotted', account_no: '222.222.2222' },
        { _id: 'c-other', account_no: '3333333333' },
        { _id: 'blank', account_no: '' },
      ],
      new Map([
        ['1111111111', new Set(['111-111-1111'])],
        ['2222222222', new Set(['2222222222'])],
      ]),
      '9999999999',
    );

    // Account a: the copy written like the snapshot. Account b: neither copy
    // is written like it and neither is digits-only, so the first one read.
    expect(plan.rewrite).toEqual(['a-dashed', 'b-spaced']);
    expect(plan.unflagOnly).toEqual(['a-plain', 'b-dotted']);
  });

  it('planSavedMethodCorrection > given a fix that keeps the number > then the copy already holding it is the one rewritten', () => {
    const plan = planSavedMethodCorrection(
      [
        { _id: 'dashed', account_no: '111-111-1111' },
        { _id: 'plain', account_no: '1111111111' },
      ],
      new Map([['1111111111', new Set(['111-111-1111'])]]),
      '1111111111',
    );

    expect(plan).toEqual({ rewrite: ['plain'], unflagOnly: ['dashed'] });
  });
});
