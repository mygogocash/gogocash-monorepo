import mongoose, { Types } from 'mongoose';
import { MembershipSchema } from 'src/admin/membership/schemas/membership.schema';
import {
  GOGOPASS_ENTITLEMENT_FRESHNESS_MS,
  revenueCatBenefitMembershipFilter,
  revenueCatHistoricalBenefitMembershipFilter,
  revenueCatMembershipQualifiesForBenefitAt,
} from './revenuecat-benefit-eligibility';
import type { RevenueCatOptions } from './revenuecat.types';

const tierId = new Types.ObjectId('65f0c0ffee1234567890abce');
const options: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: tierId.toHexString(),
  webhookAuthorization: 'authorization',
  webhookHmacSecret: 'a'.repeat(64),
};
const verifiedAt = new Date('2026-08-10T12:00:00.000Z');

function membership(overrides: Record<string, unknown> = {}) {
  return {
    end_date: new Date('2026-09-01T00:00:00.000Z'),
    last_verified_at: new Date(
      verifiedAt.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS + 1,
    ),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: 'gogopass_monthly_thb',
    source: 'revenuecat',
    start_date: new Date('2026-08-01T00:00:00.000Z'),
    status: 'active',
    tier_id: tierId,
    ...overrides,
  };
}

describe('RevenueCat benefit eligibility', () => {
  it('builds one exact, fresh, provider-managed membership filter', () => {
    expect(revenueCatBenefitMembershipFilter(options, verifiedAt)).toEqual({
      end_date: { $gt: verifiedAt },
      last_verified_at: {
        $gte: new Date(
          verifiedAt.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS,
        ),
      },
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_product_id: {
        $in: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
      },
      source: 'revenuecat',
      start_date: { $lte: verifiedAt },
      status: 'active',
      tier_id: tierId.toHexString(),
    });
  });

  it('builds the historical filter the Quest bonus reads: the current one without status and dates, freshness kept (#2867)', () => {
    expect(
      revenueCatHistoricalBenefitMembershipFilter(options, verifiedAt),
    ).toEqual({
      last_verified_at: {
        $gte: new Date(
          verifiedAt.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS,
        ),
      },
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_product_id: {
        $in: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
      },
      source: 'revenuecat',
      tier_id: tierId.toHexString(),
    });
    expect(
      revenueCatHistoricalBenefitMembershipFilter(
        { ...options, tierId: '' },
        verifiedAt,
      ),
    ).toEqual({ _id: { $exists: false } });
  });

  it.each([
    [
      'stale verification',
      membership({
        last_verified_at: new Date(
          verifiedAt.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS,
        ),
      }),
      options,
    ],
    [
      'wrong product',
      membership({ provider_product_id: 'unrelated_product' }),
      options,
    ],
    [
      'wrong entitlement',
      membership({ provider_entitlement_id: 'vip' }),
      options,
    ],
    [
      'wrong environment',
      membership({ provider_environment: 'sandbox' }),
      options,
    ],
    ['wrong tier', membership({ tier_id: new Types.ObjectId() }), options],
  ])('fails closed for %s', (_label, record, configuredOptions) => {
    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        configuredOptions,
        new Date('2026-08-09T00:00:00.000Z'),
        verifiedAt,
      ),
    ).toBe(false);
  });

  it('keeps a fresh paid projection eligible while new reconciliation is disabled', () => {
    const disabledOptions = { ...options, enabled: false };

    expect(
      revenueCatBenefitMembershipFilter(disabledOptions, verifiedAt),
    ).toEqual(revenueCatBenefitMembershipFilter(options, verifiedAt));
    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        membership(),
        disabledOptions,
        new Date('2026-08-09T00:00:00.000Z'),
        verifiedAt,
      ),
    ).toBe(true);
  });

  it('uses exact historical provider periods for delayed conversion rewards', () => {
    const record = membership({
      provider_entitlement_periods: [
        {
          end_date: new Date('2026-02-01T00:00:00.000Z'),
          entitlement_id: 'gogopass',
          environment: 'production',
          product_id: 'gogopass_monthly_thb',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          tier_id: tierId,
        },
        {
          end_date: new Date('2026-04-01T00:00:00.000Z'),
          entitlement_id: 'gogopass',
          environment: 'production',
          product_id: 'gogopass_monthly_thb',
          start_date: new Date('2026-03-01T00:00:00.000Z'),
          tier_id: tierId,
        },
      ],
    });

    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        options,
        new Date('2026-01-15T00:00:00.000Z'),
        verifiedAt,
      ),
    ).toBe(true);
    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        options,
        new Date('2026-02-15T00:00:00.000Z'),
        verifiedAt,
      ),
    ).toBe(false);
  });

  it('allows historical benefits only before the account-deletion cutoff', () => {
    const cutoff = new Date('2026-01-15T12:00:00.000Z');
    const record = membership({
      benefits_terminated_at: cutoff,
      provider_entitlement_periods: [
        {
          end_date: new Date('2026-02-01T00:00:00.000Z'),
          entitlement_id: 'gogopass',
          environment: 'production',
          product_id: 'gogopass_monthly_thb',
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          tier_id: tierId,
        },
      ],
    });

    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        options,
        new Date(cutoff.getTime() - 1),
        verifiedAt,
      ),
    ).toBe(true);
    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        options,
        cutoff,
        verifiedAt,
      ),
    ).toBe(false);
    expect(
      revenueCatMembershipQualifiesForBenefitAt(
        record,
        options,
        new Date(cutoff.getTime() + 1),
        verifiedAt,
      ),
    ).toBe(false);
  });
});

/**
 * #2867: the withdraw fee waiver, the rating boost and the Quest bonus read
 * the member's row with these filters, and the RevenueCat sync stores
 * `tier_id` as an ObjectId. While Membership.tier_id was a Mixed path, the
 * configured tier id stayed a string and the filters matched no row.
 */
describe('RevenueCat benefit filters on the Membership schema (#2867)', () => {
  function castOnMemberships(
    filter: Record<string, unknown>,
  ): Record<string, unknown> {
    const model = (mongoose.models.BenefitFilterCastSpec ??
      mongoose.model(
        'BenefitFilterCastSpec',
        MembershipSchema,
        'memberships',
      )) as unknown as mongoose.Model<Record<string, unknown>>;
    return model.find(filter).cast(model) as Record<string, unknown>;
  }

  it('casts the configured tier id in the current filter to the ObjectId the sync stores', () => {
    const cast = castOnMemberships(
      revenueCatBenefitMembershipFilter(options, verifiedAt),
    );

    expect(cast.tier_id).toBeInstanceOf(Types.ObjectId);
    expect(String(cast.tier_id)).toBe(tierId.toHexString());
  });

  it('casts it in the historical filter the Quest bonus reads too', () => {
    const cast = castOnMemberships(
      revenueCatHistoricalBenefitMembershipFilter(options, verifiedAt),
    );

    expect(cast.tier_id).toBeInstanceOf(Types.ObjectId);
    expect(String(cast.tier_id)).toBe(tierId.toHexString());
  });

  it('casts the filter for an unconfigured tier without a CastError, still matching no row', () => {
    const unconfigured = { ...options, tierId: '' };

    expect(
      castOnMemberships(
        revenueCatBenefitMembershipFilter(unconfigured, verifiedAt),
      ),
    ).toEqual({ _id: { $exists: false } });
  });
});
