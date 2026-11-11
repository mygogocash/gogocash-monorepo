import mongoose from 'mongoose';
import type { RevenueCatOptions } from './revenuecat.types';

export const GOGOPASS_ENTITLEMENT_FRESHNESS_MS = 24 * 60 * 60 * 1000;

type MembershipBenefitRecord = Record<string, unknown>;

function validDate(value: unknown): Date | null {
  const date = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(date.getTime()) ? null : date;
}

function exactProviderIdentity(
  membership: MembershipBenefitRecord,
  options: RevenueCatOptions,
): boolean {
  return Boolean(
    String(membership.source ?? '') === 'revenuecat' &&
    String(membership.tier_id ?? '') === options.tierId &&
    String(membership.provider_entitlement_id ?? '') ===
      options.entitlementId &&
    String(membership.provider_environment ?? '') ===
      options.acceptedEnvironment &&
    options.productIds.includes(String(membership.provider_product_id ?? '')),
  );
}

function verificationIsFresh(
  membership: MembershipBenefitRecord,
  verifiedAt: Date,
): boolean {
  const lastVerifiedAt = validDate(membership.last_verified_at);
  return Boolean(
    lastVerifiedAt &&
    lastVerifiedAt.getTime() >
      verifiedAt.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS &&
    lastVerifiedAt.getTime() <= verifiedAt.getTime(),
  );
}

/** Exact Mongo filter for benefits that must be active at the read time. */
export function revenueCatBenefitMembershipFilter(
  options: RevenueCatOptions,
  at: Date,
): Record<string, unknown> {
  if (!options.tierId || options.productIds.length === 0) {
    return { _id: mongoose.trusted({ $exists: false }) };
  }
  return {
    end_date: mongoose.trusted({ $gt: at }),
    last_verified_at: mongoose.trusted({
      $gte: new Date(at.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS),
    }),
    provider_entitlement_id: options.entitlementId,
    provider_environment: options.acceptedEnvironment,
    provider_product_id: mongoose.trusted({ $in: [...options.productIds] }),
    source: 'revenuecat',
    start_date: mongoose.trusted({ $lte: at }),
    status: 'active',
    tier_id: options.tierId,
  };
}

/** Exact Mongo filter for an immutable historical reward lookup. */
export function revenueCatHistoricalBenefitMembershipFilter(
  options: RevenueCatOptions,
  verifiedAt: Date,
): Record<string, unknown> {
  const current = revenueCatBenefitMembershipFilter(options, verifiedAt);
  if ('_id' in current) return current;
  const {
    end_date: _endDate,
    start_date: _startDate,
    status: _status,
    ...historical
  } = current;
  return historical;
}

/**
 * Defense-in-depth after the Mongo filter. Historical periods are authoritative
 * for delayed Quest events; current dates are the compatibility fallback for
 * provider rows written before period history was introduced.
 */
export function revenueCatMembershipQualifiesForBenefitAt(
  membership: MembershipBenefitRecord | null | undefined,
  options: RevenueCatOptions,
  benefitAt: Date,
  verifiedAt: Date,
): boolean {
  if (
    !membership ||
    !exactProviderIdentity(membership, options) ||
    !verificationIsFresh(membership, verifiedAt)
  ) {
    return false;
  }
  if (
    membership.benefits_terminated_at !== undefined &&
    membership.benefits_terminated_at !== null
  ) {
    const benefitsTerminatedAt = validDate(membership.benefits_terminated_at);
    if (!benefitsTerminatedAt || benefitAt >= benefitsTerminatedAt) {
      return false;
    }
  }
  const periods = membership.provider_entitlement_periods;
  if (Array.isArray(periods) && periods.length > 0) {
    return periods.some((candidate) => {
      if (!candidate || typeof candidate !== 'object') return false;
      const period = candidate as MembershipBenefitRecord;
      const start = validDate(period.start_date);
      const end = validDate(period.end_date);
      return Boolean(
        start &&
        end &&
        start <= benefitAt &&
        end > benefitAt &&
        String(period.tier_id ?? '') === options.tierId &&
        String(period.entitlement_id ?? '') === options.entitlementId &&
        String(period.environment ?? '') === options.acceptedEnvironment &&
        options.productIds.includes(String(period.product_id ?? '')),
      );
    });
  }

  const start = validDate(membership.start_date);
  const end = validDate(membership.end_date);
  return Boolean(start && end && start <= benefitAt && end > benefitAt);
}
