import { model, models } from 'mongoose';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './withdraw-fee-coupon.schema';

describe('WithdrawFeeCoupon schema integer contract', () => {
  const CouponModel =
    models.WithdrawFeeCouponIntegerContract ||
    model<WithdrawFeeCoupon>(
      'WithdrawFeeCouponIntegerContract',
      WithdrawFeeCouponSchema.clone(),
    );

  const makeCoupon = (overrides: Record<string, unknown>) =>
    new CouponModel({
      code: 'SAVE10',
      name: 'Save ten',
      discount_mode: 'waive',
      discount_value: 0,
      currency: 'THB',
      start_at: new Date('2026-01-01T00:00:00.000Z'),
      end_at: new Date('2026-12-31T00:00:00.000Z'),
      ...overrides,
    });

  it.each(['quantity', 'usage_per_user'] as const)(
    'rejects a fractional %s even when validation is bypassed at the HTTP layer',
    async (property) => {
      const coupon = makeCoupon({
        unlimited_quantity: property === 'quantity' ? false : true,
        [property]: 1.5,
      });

      const error = await coupon.validate().catch((caught: unknown) => caught);
      expect(
        (error as { errors?: Record<string, unknown> }).errors?.[property],
      ).toBeDefined();
    },
  );
});

describe('WithdrawFeeCoupon schema Daily Rewards expansion (expand-only)', () => {
  const CouponModel =
    models.WithdrawFeeCouponOwnershipContract ||
    model<WithdrawFeeCoupon>(
      'WithdrawFeeCouponOwnershipContract',
      WithdrawFeeCouponSchema.clone(),
    );

  const base = {
    code: 'SAVE10',
    name: 'Save ten',
    discount_mode: 'waive',
    discount_value: 0,
    currency: 'THB',
    start_at: new Date('2026-01-01T00:00:00.000Z'),
    end_at: new Date('2026-12-31T00:00:00.000Z'),
  };

  it('keeps an admin-authored coupon valid with none of the new fields', async () => {
    const coupon = new CouponModel(base);
    await expect(coupon.validate()).resolves.toBeUndefined();
    expect(coupon.get('assigned_user_id')).toBeUndefined();
    expect(coupon.get('source')).toBeUndefined();
    expect(coupon.get('source_key')).toBeUndefined();
  });

  it('accepts a daily_checkin coupon bound to a member', async () => {
    const coupon = new CouponModel({
      ...base,
      code: 'FREEWD0123456789',
      assigned_user_id: '65f0c0ffee1234567890a001',
      source: 'daily_checkin',
      source_key: 'daily_checkin:65f0c0ffee1234567890a001:cycle-1',
    });
    await expect(coupon.validate()).resolves.toBeUndefined();
    expect(String(coupon.get('assigned_user_id'))).toBe(
      '65f0c0ffee1234567890a001',
    );
  });

  it('rejects an unknown source value', async () => {
    const error = await new CouponModel({ ...base, source: 'promo_blast' })
      .validate()
      .catch((caught: unknown) => caught);
    expect(
      (error as { errors?: Record<string, unknown> }).errors?.source,
    ).toBeDefined();
  });

  it('declares a sparse assignee index and a unique partial source_key index', () => {
    const indexes = WithdrawFeeCouponSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { assigned_user_id: 1 },
          expect.objectContaining({
            name: 'withdraw_fee_coupon_assigned_user_id',
            sparse: true,
          }),
        ],
        [
          { source_key: 1 },
          expect.objectContaining({
            name: 'uniq_withdraw_fee_coupon_source_key',
            unique: true,
            partialFilterExpression: { source_key: { $type: 'string' } },
          }),
        ],
      ]),
    );
  });

  it('indexes source + createdAt so the D8 budget alert counts one Bangkok day without a collection scan', () => {
    // The alert runs `countDocuments({ source: 'daily_checkin', createdAt:
    // { $gte, $lt } })` after every issued coupon: an equality then a range,
    // which this compound index serves directly. Not unique and not partial,
    // so the build cannot fail and the planner never has to prove a subset.
    const index = WithdrawFeeCouponSchema.indexes().find(
      ([, options]) =>
        options?.name === 'withdraw_fee_coupon_source_created_at',
    );
    expect(index).toBeDefined();
    const [fields, options] = index!;
    expect(fields).toEqual({ source: 1, createdAt: 1 });
    expect(Object.keys(fields)).toEqual(['source', 'createdAt']);
    expect(options).not.toHaveProperty('unique');
    expect(options).not.toHaveProperty('partialFilterExpression');
  });
});
