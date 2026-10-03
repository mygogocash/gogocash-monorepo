import { Types } from 'mongoose';

import {
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  payoutMethodIdsForAccounts,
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
});
