import { UserSchema } from 'src/user/schemas/user.schema';
import {
  GOGOPASS_REQUIRED_INDEXES,
  gogopassIndexMatches,
  revenueCatAppUserIdLookup,
} from './gogopass-index.contract';

describe('GoGoPass index contract', () => {
  it('given an app user id lookup > then it restates the identity index partial filter, which MongoDB needs to plan that index', () => {
    const identity = GOGOPASS_REQUIRED_INDEXES.find(
      ({ name }) => name === 'uniq_user_revenuecat_app_user_id',
    );
    const lookup = revenueCatAppUserIdLookup(['a', 'b']);

    expect(lookup.$in).toEqual(['a', 'b']);
    const { $in: _ids, ...restated } = lookup;
    expect(restated).toEqual(
      identity?.partialFilterExpression?.revenuecat_app_user_id,
    );
  });

  it('keeps the RevenueCat identity index out of the legacy auto-indexed User schema', () => {
    expect(
      UserSchema.indexes().some(
        ([, options]) => options.name === 'uniq_user_revenuecat_app_user_id',
      ),
    ).toBe(false);
  });

  it('pins every safety-critical uniqueness and refresh-query index', () => {
    expect(
      GOGOPASS_REQUIRED_INDEXES.map(
        ({ collection, name }) => `${collection}.${name}`,
      ),
    ).toEqual([
      'users.uniq_user_revenuecat_app_user_id',
      'memberships.uniq_membership_user_id',
      'memberships.gogopass_revenuecat_refresh',
      'gogopass_enrollment_permits.uniq_gogopass_permit_slot',
      'gogopass_enrollment_permits.uniq_gogopass_permit_user',
      'gogopass_enrollment_permits.uniq_gogopass_permit_app_user',
      'gogopass_enrollment_permits.gogopass_permit_status_expiry',
      'gogopass_enrollment_permits.gogopass_purchase_started_reconciliation',
      'revenuecat_webhook_inbox.uniq_revenuecat_webhook_event_id',
      'gogopass_benefit_redemptions.uniq_gogopass_withdraw_benefit',
      'gogopass_benefit_redemptions.uniq_gogopass_monthly_benefit_slot',
      'gogopass_benefit_redemptions.gogopass_monthly_benefit_usage',
    ]);
  });

  it('requires the exact name, key, uniqueness, partial filter, and visible non-TTL options', () => {
    const required = GOGOPASS_REQUIRED_INDEXES[0];
    expect(
      gogopassIndexMatches(
        {
          key: { ...required.key },
          name: required.name,
          unique: true,
          partialFilterExpression: {
            revenuecat_app_user_id: { $type: 'string', $gt: '' },
          },
        },
        required,
      ),
    ).toBe(true);
    expect(
      gogopassIndexMatches(
        {
          key: { ...required.key },
          name: required.name,
          unique: true,
          sparse: true,
        },
        required,
      ),
    ).toBe(false);
    expect(
      gogopassIndexMatches(
        {
          key: { ...required.key },
          name: required.name,
          unique: true,
          hidden: true,
          partialFilterExpression: required.partialFilterExpression,
        },
        required,
      ),
    ).toBe(false);
  });

  it('accepts only the pinned legacy membership index name with the exact safe options', () => {
    const required = GOGOPASS_REQUIRED_INDEXES.find(
      ({ name }) => name === 'uniq_membership_user_id',
    )!;

    expect(
      gogopassIndexMatches(
        { key: { user_id: 1 }, name: 'user_id_1', unique: true },
        required,
      ),
    ).toBe(true);
    expect(
      gogopassIndexMatches(
        { key: { user_id: 1 }, name: 'user_id_1' },
        required,
      ),
    ).toBe(false);
    expect(
      gogopassIndexMatches(
        { key: { user_id: 1 }, name: 'some_other_name', unique: true },
        required,
      ),
    ).toBe(false);
  });
});
