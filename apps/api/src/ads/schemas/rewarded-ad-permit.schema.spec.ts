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

  it("declares the settlement sweep's page-read index: its equality fields, then its sort (#9046 review)", () => {
    const unsettled = RewardedAdPermitSchema.indexes().filter(
      ([, options]) =>
        (options as { name?: string }).name ===
        'idx_rewarded_ad_permit_unsettled',
    );
    // Exactly one declaration under this name, so the key order checked
    // below is the one that is built.
    expect(unsettled).toHaveLength(1);
    const [fields, options] = unsettled[0] as [
      Record<string, unknown>,
      { unique?: boolean; partialFilterExpression?: unknown },
    ];
    // Key order matters: equality first, then the sort the page reads by.
    expect(Object.entries(fields)).toEqual([
      ['status', 1],
      ['points_settled_at', 1],
      ['updatedAt', 1],
      ['permit_id', 1],
    ]);
    expect(options.unique).toBeUndefined();
    expect(options.partialFilterExpression).toBeUndefined();
  });

  it('allows at most one consumed permit per doubled grant', () => {
    const indexes = RewardedAdPermitSchema.indexes();
    const consumedGrant = indexes.find(
      ([, options]) =>
        (options as { name?: string }).name ===
        'uniq_rewarded_ad_consumed_grant',
    );
    expect(consumedGrant).toBeDefined();
    const [fields, options] = consumedGrant as [
      Record<string, unknown>,
      { unique?: boolean; partialFilterExpression?: unknown },
    ];
    expect(fields).toEqual({ grant_key: 1 });
    expect(options.unique).toBe(true);
    expect(options.partialFilterExpression).toEqual({
      status: 'consumed',
      grant_key: { $type: 'string', $gt: '' },
    });
  });

  it('stores what a double permit names and pays', () => {
    for (const path of ['grant_source', 'grant_key', 'reward_points']) {
      expect(RewardedAdPermitSchema.path(path)).toBeDefined();
    }
  });

  it('stores the settle time as an optional date, so strict mode never drops its $set', () => {
    const path = RewardedAdPermitSchema.path('points_settled_at');
    expect(path.instance).toBe('Date');
    expect(path.isRequired).toBeFalsy();
  });
});
