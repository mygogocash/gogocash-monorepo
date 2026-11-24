import type { RevenueCatEnvironment } from './revenuecat.types';

/**
 * One period of a membership's provider history. The tier id is compared as
 * text (`String(tier_id)`), so it may be the id's text, as the entitlement
 * service holds it since #6404 Part 6, or any value that prints as it.
 */
export type RevenueCatEntitlementPeriod<TierId = string> = {
  end_date: Date;
  entitlement_id: string;
  environment: RevenueCatEnvironment;
  product_id: string;
  start_date: Date;
  tier_id: TierId;
};

const MAX_REVENUECAT_ENTITLEMENT_PERIODS = 120;

function sameEntitlementPeriodIdentity<TierId>(
  left: RevenueCatEntitlementPeriod<TierId>,
  right: RevenueCatEntitlementPeriod<TierId>,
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
export function mergeRevenueCatEntitlementPeriods<TierId>(
  existing: RevenueCatEntitlementPeriod<TierId>[],
  next: RevenueCatEntitlementPeriod<TierId>,
): RevenueCatEntitlementPeriod<TierId>[] {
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
