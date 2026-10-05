import {
  isAllowedWithdrawStatusTransition,
  shouldRestoreWithdrawFeeCoupon,
  type WithdrawAdminStatus,
} from './restore-withdraw-fee-coupon';

describe('shouldRestoreWithdrawFeeCoupon', () => {
  it('shouldRestoreWithdrawFeeCoupon > given pending to rejected with coupon > then true', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'pending',
        nextStatus: 'rejected',
        couponId: 'abc',
      }),
    ).toBe(true);
  });

  it('shouldRestoreWithdrawFeeCoupon > given already rejected > then false', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'rejected',
        nextStatus: 'rejected',
        couponId: 'abc',
      }),
    ).toBe(false);
  });

  it('shouldRestoreWithdrawFeeCoupon > given reject without coupon > then false', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'pending',
        nextStatus: 'rejected',
        couponId: undefined,
      }),
    ).toBe(false);
  });

  it('shouldRestoreWithdrawFeeCoupon > given approve > then false', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'pending',
        nextStatus: 'approved',
        couponId: 'abc',
      }),
    ).toBe(false);
  });
});

describe('shouldRestoreWithdrawFeeCoupon > returned transfer (#3113)', () => {
  it('given approved to returned with a coupon > then the coupon is restored like a reject', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'approved',
        nextStatus: 'returned',
        couponId: 'abc',
      }),
    ).toBe(true);
  });

  it('given an already-returned replay > then nothing is restored twice', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'returned',
        nextStatus: 'returned',
        couponId: 'abc',
      }),
    ).toBe(false);
  });

  it('given returned without a coupon > then false', () => {
    expect(
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: 'approved',
        nextStatus: 'returned',
        couponId: undefined,
      }),
    ).toBe(false);
  });
});

describe('isAllowedWithdrawStatusTransition', () => {
  it.each([
    ['pending', 'approved'],
    ['pending', 'rejected'],
    ['pending', 'awaiting_payout_details'],
    ['awaiting_payout_details', 'pending'],
    ['awaiting_payout_details', 'rejected'],
    ['awaiting_payout_details', 'awaiting_payout_details'],
    ['rejected', 'rejected'],
    // #3113: a confirmed bank transfer the bank sent back.
    ['approved', 'returned'],
    ['returned', 'returned'],
  ])('allows %s -> %s', (previousStatus, nextStatus) => {
    expect(
      isAllowedWithdrawStatusTransition(
        previousStatus,
        nextStatus as WithdrawAdminStatus,
      ),
    ).toBe(true);
  });

  it.each([
    ['rejected', 'pending'],
    ['rejected', 'approved'],
    ['pending', 'paid'],
    ['awaiting_payout_details', 'approved'],
    ['awaiting_payout_details', 'paid'],
    ['approved', 'rejected'],
    ['approved', 'paid'],
    ['paid', 'pending'],
    ['paid', 'rejected'],
    // #3113: only a confirmed bank transfer can come back. Anything else was
    // never sent (pending, awaiting details, rejected), is not a bank
    // transfer (paid), or is a legacy spelling to normalise first (completed).
    ['pending', 'returned'],
    ['awaiting_payout_details', 'returned'],
    ['rejected', 'returned'],
    ['paid', 'returned'],
    ['completed', 'returned'],
    ['returned', 'approved'],
    ['returned', 'pending'],
    ['returned', 'rejected'],
  ])('rejects terminal transition %s -> %s', (previousStatus, nextStatus) => {
    expect(
      isAllowedWithdrawStatusTransition(
        previousStatus,
        nextStatus as WithdrawAdminStatus,
      ),
    ).toBe(false);
  });
});
