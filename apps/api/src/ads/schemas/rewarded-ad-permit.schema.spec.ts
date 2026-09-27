import { Types, model } from 'mongoose';

import {
  RewardedAdPermitSchema,
  REWARDED_AD_PERMIT_COLLECTION,
} from './rewarded-ad-permit.schema';

describe('RewardedAdPermitSchema', () => {
  it('declares unique fences for permit_id, one issued permit per user, and SSV transaction_id', () => {
    expect(REWARDED_AD_PERMIT_COLLECTION).toBe('rewarded_ad_permits');
    const indexes = RewardedAdPermitSchema.indexes();
    const byName = Object.fromEntries(
      indexes.map(([fields, options]) => [
        (options as { name?: string }).name ?? JSON.stringify(fields),
        { fields, options },
      ]),
    );
    expect(byName.uniq_rewarded_ad_permit_id.fields).toEqual({ permit_id: 1 });
    expect(byName.uniq_rewarded_ad_permit_id.options.unique).toBe(true);
    expect(byName.uniq_rewarded_ad_issued_permit_per_user.fields).toEqual({
      user_id: 1,
    });
    expect(byName.uniq_rewarded_ad_issued_permit_per_user.options.unique).toBe(
      true,
    );
    expect(
      byName.uniq_rewarded_ad_issued_permit_per_user.options
        .partialFilterExpression,
    ).toEqual({ status: 'issued' });
    expect(byName.uniq_rewarded_ad_ssv_transaction_id.fields).toEqual({
      ssv_transaction_id: 1,
    });
    expect(byName.uniq_rewarded_ad_ssv_transaction_id.options.unique).toBe(
      true,
    );
    expect(
      byName.uniq_rewarded_ad_ssv_transaction_id.options
        .partialFilterExpression,
    ).toEqual({
      ssv_transaction_id: { $type: 'string', $gt: '' },
    });
  });

  it('allows at most one consumed Daily Rewards boost per member per Bangkok day', () => {
    const boostFence = RewardedAdPermitSchema.indexes().find(
      ([, options]) =>
        (options as { name?: string }).name ===
        'uniq_rewarded_ad_boost_consumed_per_user_day',
    );
    expect(boostFence).toEqual([
      { user_id: 1, day_key: 1 },
      expect.objectContaining({
        unique: true,
        partialFilterExpression: {
          placement_id: 'daily_checkin_boost',
          status: 'consumed',
        },
      }),
    ]);
  });

  it('keeps the legacy fences and the existing lookup index unchanged (expand-only)', () => {
    const names = RewardedAdPermitSchema.indexes().map(
      ([fields, options]) =>
        (options as { name?: string }).name ?? JSON.stringify(fields),
    );
    expect(names).toEqual([
      'uniq_rewarded_ad_permit_id',
      'uniq_rewarded_ad_issued_permit_per_user',
      'uniq_rewarded_ad_ssv_transaction_id',
      JSON.stringify({ user_id: 1, day_key: 1, status: 1 }),
      'uniq_rewarded_ad_boost_consumed_per_user_day',
    ]);
  });

  it('snapshots an optional integer boost of at most half the daily cap', () => {
    const boost = RewardedAdPermitSchema.path('boost_points') as unknown as {
      isRequired?: boolean;
      options: { min?: number; max?: number };
    };
    expect(boost.options).toMatchObject({ min: 1, max: 25 });
    expect(boost.isRequired).toBeFalsy();

    const Permit = model('RewardedAdPermitBoostSpec', RewardedAdPermitSchema);
    const base = {
      permit_id: 'p1',
      user_id: new Types.ObjectId(),
      placement_id: 'daily_checkin_boost',
      status: 'issued',
      day_key: '2026-09-02',
      expires_at: new Date(),
    };
    expect(
      new Permit({ ...base, boost_points: 15 }).validateSync(),
    ).toBeUndefined();
    expect(new Permit(base).validateSync()).toBeUndefined();
    for (const bad of [0, 26, 2.5]) {
      expect(
        new Permit({ ...base, boost_points: bad }).validateSync()?.errors
          .boost_points,
      ).toBeDefined();
    }
    expect(
      new Permit({ ...base, placement_id: 'other' }).validateSync()?.errors
        .placement_id,
    ).toBeDefined();
  });

  it('accepts only the known placements', () => {
    const placement = RewardedAdPermitSchema.path(
      'placement_id',
    ) as unknown as { enumValues?: string[] };
    expect(placement.enumValues).toEqual([
      'daily_bonus',
      'daily_checkin_boost',
    ]);
  });
});
