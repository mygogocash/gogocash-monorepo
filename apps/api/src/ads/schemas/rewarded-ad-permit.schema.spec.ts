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
});
