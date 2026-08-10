import { Types } from 'mongoose';
import type { RevenueCatEnvironment } from './revenuecat.types';

export type RevenueCatEntitlementPeriod = {
  end_date: Date;
  entitlement_id: string;
  environment: RevenueCatEnvironment;
  product_id: string;
  start_date: Date;
  tier_id: Types.ObjectId;
};

const MAX_REVENUECAT_ENTITLEMENT_PERIODS = 120;

function sameEntitlementPeriodIdentity(
  left: RevenueCatEntitlementPeriod,
  right: RevenueCatEntitlementPeriod,
): boolean {
  return (
    left.entitlement_id === right.entitlement_id &&
    left.environment === right.environment &&
    left.product_id === right.product_id &&
    left.start_date.getTime() === right.start_date.getTime() &&
    String(left.tier_id) === String(right.tier_id)
  );
}

/**
 * Keeps provider entitlement history bounded while replacing the mutable end
 * of one continuous subscription span with the latest provider truth.
 */
export function mergeRevenueCatEntitlementPeriods(
  existing: RevenueCatEntitlementPeriod[],
  next: RevenueCatEntitlementPeriod,
): RevenueCatEntitlementPeriod[] {
  const periods = existing.map((period) => ({ ...period }));
  const match = periods.findIndex((period) =>
    sameEntitlementPeriodIdentity(period, next),
  );
  if (match >= 0) {
    periods[match] = { ...next };
  } else {
    periods.push({ ...next });
  }

  return periods
    .sort(
      (left, right) => left.start_date.getTime() - right.start_date.getTime(),
    )
    .slice(-MAX_REVENUECAT_ENTITLEMENT_PERIODS);
}
