import {
  goGoPassStatusEnvironment,
  isGoGoPassReviewSandboxAccount,
  revenueCatEnvironmentRecordable,
  revenueCatMembershipInAcceptedEnvironment,
} from './gogopass-review-sandbox';
import {
  revenueCatBenefitMembershipFilter,
  revenueCatHistoricalBenefitMembershipFilter,
  revenueCatMembershipQualifiesForBenefitAt,
} from './revenuecat-benefit-eligibility';
import type { RevenueCatOptions } from './revenuecat.types';

const reviewer = '65f0c0ffee1234567890abd0';
const member = '65f0c0ffee1234567890abd1';
const tierId = '65f0c0ffee1234567890abce';
const now = new Date('2026-09-27T05:00:00.000Z');

function options(
  overrides: Partial<RevenueCatOptions> = {},
): RevenueCatOptions {
  return {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://api.revenuecat.com/v1',
    apiKey: 'test-only',
    enabled: true,
    entitlementId: 'gogopass',
    pilotUserIds: [],
    productIds: ['gogopass_annual_thb_v2', 'gogopass_monthly_thb_v2'],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    reviewSandboxUserIds: [reviewer],
    tierId,
    webhookAuthorization: 'Bearer test-only',
    webhookHmacSecret: 'test-only',
    ...overrides,
  };
}

function reviewerSandboxMembership(overrides: Record<string, unknown> = {}) {
  return {
    end_date: new Date('2026-09-27T05:05:00.000Z'),
    last_verified_at: now,
    provider_entitlement_id: 'gogopass',
    provider_entitlement_periods: [
      {
        end_date: new Date('2026-09-27T05:05:00.000Z'),
        entitlement_id: 'gogopass',
        environment: 'sandbox',
        product_id: 'gogopass_monthly_thb_v2',
        start_date: new Date('2026-09-27T04:55:00.000Z'),
        tier_id: tierId,
      },
    ],
    provider_environment: 'sandbox',
    provider_product_id: 'gogopass_monthly_thb_v2',
    source: 'revenuecat',
    start_date: new Date('2026-09-27T04:55:00.000Z'),
    status: 'active',
    tier_id: tierId,
    user_id: reviewer,
    ...overrides,
  };
}

describe('GoGoPass App Review sandbox', () => {
  describe('isGoGoPassReviewSandboxAccount', () => {
    it('given an allowlisted account on a production-truth API > then it is a review account', () => {
      expect(isGoGoPassReviewSandboxAccount(options(), reviewer)).toBe(true);
      expect(
        isGoGoPassReviewSandboxAccount(options(), reviewer.toUpperCase()),
      ).toBe(true);
    });

    it('given any other account, an empty value or no allowlist > then it is not', () => {
      expect(isGoGoPassReviewSandboxAccount(options(), member)).toBe(false);
      expect(isGoGoPassReviewSandboxAccount(options(), '')).toBe(false);
      expect(isGoGoPassReviewSandboxAccount(options(), undefined)).toBe(false);
      expect(
        isGoGoPassReviewSandboxAccount(
          options({ reviewSandboxUserIds: undefined }),
          reviewer,
        ),
      ).toBe(false);
      expect(
        isGoGoPassReviewSandboxAccount(
          options({ reviewSandboxUserIds: [] }),
          reviewer,
        ),
      ).toBe(false);
    });

    it('given a sandbox-truth API (staging) > then the allowlist grants nothing extra', () => {
      expect(
        isGoGoPassReviewSandboxAccount(
          options({ acceptedEnvironment: 'sandbox' }),
          reviewer,
        ),
      ).toBe(false);
    });
  });

  describe('revenueCatEnvironmentRecordable', () => {
    it('given the accepted environment > then any account may record it', () => {
      expect(
        revenueCatEnvironmentRecordable(options(), member, 'production'),
      ).toBe(true);
      expect(
        revenueCatEnvironmentRecordable(
          options({ acceptedEnvironment: 'sandbox' }),
          member,
          'sandbox',
        ),
      ).toBe(true);
    });

    it('given sandbox truth on a production API > then only the allowlisted review account may record it', () => {
      expect(
        revenueCatEnvironmentRecordable(options(), reviewer, 'sandbox'),
      ).toBe(true);
      expect(
        revenueCatEnvironmentRecordable(options(), member, 'sandbox'),
      ).toBe(false);
    });

    it('given a missing or unknown environment > then nobody may record it', () => {
      for (const environment of [undefined, null, '', 'SANDBOX', 'staging']) {
        expect(
          revenueCatEnvironmentRecordable(options(), reviewer, environment),
        ).toBe(false);
      }
    });

    it('given a sandbox-truth API > then the review account still cannot record production truth', () => {
      expect(
        revenueCatEnvironmentRecordable(
          options({ acceptedEnvironment: 'sandbox' }),
          reviewer,
          'production',
        ),
      ).toBe(false);
    });
  });

  describe('goGoPassStatusEnvironment', () => {
    it('given the review account with a sandbox row > then the row is shown in sandbox', () => {
      expect(
        goGoPassStatusEnvironment(
          options(),
          reviewer,
          reviewerSandboxMembership(),
        ),
      ).toBe('sandbox');
    });

    it('given any other account, a production row or no row > then the accepted environment is used', () => {
      expect(
        goGoPassStatusEnvironment(
          options(),
          member,
          reviewerSandboxMembership(),
        ),
      ).toBe('production');
      expect(
        goGoPassStatusEnvironment(
          options(),
          reviewer,
          reviewerSandboxMembership({ provider_environment: 'production' }),
        ),
      ).toBe('production');
      expect(goGoPassStatusEnvironment(options(), reviewer, null)).toBe(
        'production',
      );
    });
  });

  describe('money benefits stay off for the review sandbox row', () => {
    it('given the review sandbox row > then no benefit eligibility path qualifies it', () => {
      const membership = reviewerSandboxMembership();
      expect(
        revenueCatMembershipQualifiesForBenefitAt(
          membership,
          options(),
          now,
          now,
        ),
      ).toBe(false);
      expect(revenueCatBenefitMembershipFilter(options(), now)).toMatchObject({
        provider_environment: 'production',
      });
      expect(
        revenueCatHistoricalBenefitMembershipFilter(options(), now),
      ).toMatchObject({ provider_environment: 'production' });
    });

    it('given the review sandbox row > then it never counts for a tier-gated Quest audience', () => {
      expect(
        revenueCatMembershipInAcceptedEnvironment(
          reviewerSandboxMembership(),
          options(),
        ),
      ).toBe(false);
    });

    it('given a production RevenueCat row or a manual membership > then the audience rule is unchanged', () => {
      expect(
        revenueCatMembershipInAcceptedEnvironment(
          reviewerSandboxMembership({ provider_environment: 'production' }),
          options(),
        ),
      ).toBe(true);
      expect(
        revenueCatMembershipInAcceptedEnvironment(
          { source: 'manual' },
          options(),
        ),
      ).toBe(true);
      expect(revenueCatMembershipInAcceptedEnvironment({}, options())).toBe(
        true,
      );
      expect(
        revenueCatMembershipInAcceptedEnvironment(
          reviewerSandboxMembership(),
          options({ acceptedEnvironment: 'sandbox' }),
        ),
      ).toBe(true);
    });

    it('given a RevenueCat row with no environment > then it does not count', () => {
      expect(
        revenueCatMembershipInAcceptedEnvironment(
          reviewerSandboxMembership({ provider_environment: undefined }),
          options(),
        ),
      ).toBe(false);
      expect(revenueCatMembershipInAcceptedEnvironment(null, options())).toBe(
        false,
      );
    });
  });
});
