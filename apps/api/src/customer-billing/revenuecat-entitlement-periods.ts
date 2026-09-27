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

function sameEntitlementScope(
  left: RevenueCatEntitlementPeriod,
  right: RevenueCatEntitlementPeriod,
): boolean {
  return (
    left.entitlement_id === right.entitlement_id &&
    left.environment === right.environment &&
    String(left.tier_id) === String(right.tier_id)
  );
}

function sameEntitlementPeriodIdentity(
  left: RevenueCatEntitlementPeriod,
  right: RevenueCatEntitlementPeriod,
): boolean {
  return (
    sameEntitlementScope(left, right) &&
    left.product_id === right.product_id &&
    left.start_date.getTime() === right.start_date.getTime()
  );
}

function boundedHistory(
  periods: RevenueCatEntitlementPeriod[],
): RevenueCatEntitlementPeriod[] {
  return periods
    .sort(
      (left, right) => left.start_date.getTime() - right.start_date.getTime(),
    )
    .slice(-MAX_REVENUECAT_ENTITLEMENT_PERIODS);
}

/**
 * The period that `next` continues: among periods of the same entitlement,
 * environment and tier that start inside `next`'s span, the latest one. On a
 * start-time tie the one already on `next`'s product wins, so rows written
 * before switch-aware merging (two products sharing the span start) still
 * extend the right period.
 */
function currentSpanPeriodIndex(
  periods: RevenueCatEntitlementPeriod[],
  next: RevenueCatEntitlementPeriod,
): number {
  let current = -1;
  periods.forEach((period, index) => {
    if (
      !sameEntitlementScope(period, next) ||
      period.start_date.getTime() < next.start_date.getTime()
    ) {
      return;
    }
    if (current < 0) {
      current = index;
      return;
    }
    const best = periods[current];
    const later = period.start_date.getTime() > best.start_date.getTime();
    const tieOnNextProduct =
      period.start_date.getTime() === best.start_date.getTime() &&
      period.product_id === next.product_id &&
      best.product_id !== next.product_id;
    if (later || tieOnNextProduct) current = index;
  });
  return current;
}

/**
 * Keeps provider entitlement history bounded while replacing the mutable end
 * of one continuous subscription span with the latest provider truth.
 *
 * `next.start_date` is the membership span start. Inside that span:
 * - the current period on the same product is extended to `next.end_date`
 *   (renewals, trial conversion, refresh after a plan switch, early expiry);
 * - a different allowlisted product (upgrade, renewal-time downgrade, legacy
 *   SKU to v2) closes the current period at `productSwitchedAt` and opens the
 *   new product's period there, so two products never cover the same instant.
 *   The boundary never moves past the old period's end, which keeps a
 *   renewal-time switch contiguous. Without a usable `productSwitchedAt`
 *   (absent, malformed, or outside the current period and `next`) the merge
 *   keeps its pre-switch behavior.
 */
export function mergeRevenueCatEntitlementPeriods(
  existing: RevenueCatEntitlementPeriod[],
  next: RevenueCatEntitlementPeriod,
  productSwitchedAt?: Date,
): RevenueCatEntitlementPeriod[] {
  const periods = existing.map((period) => ({ ...period }));
  const currentIndex = currentSpanPeriodIndex(periods, next);
  const current = currentIndex >= 0 ? periods[currentIndex] : undefined;

  if (current && current.product_id === next.product_id) {
    periods[currentIndex] = { ...current, end_date: next.end_date };
    return boundedHistory(periods);
  }

  const switchAt =
    productSwitchedAt instanceof Date &&
    !Number.isNaN(productSwitchedAt.getTime())
      ? productSwitchedAt.getTime()
      : Number.NaN;
  // The current period starts inside next's span, so this also keeps the
  // switch at or after next.start_date.
  if (
    current &&
    switchAt >= current.start_date.getTime() &&
    switchAt < next.end_date.getTime()
  ) {
    const boundary = new Date(Math.min(switchAt, current.end_date.getTime()));
    if (boundary.getTime() <= current.start_date.getTime()) {
      // The switch landed on the old period's first instant: it never
      // covered anything, so the new product takes its place.
      periods[currentIndex] = { ...next, start_date: current.start_date };
    } else {
      periods[currentIndex] = { ...current, end_date: boundary };
      periods.push({ ...next, start_date: boundary });
    }
    return boundedHistory(periods);
  }

  const match = periods.findIndex((period) =>
    sameEntitlementPeriodIdentity(period, next),
  );
  if (match >= 0) {
    periods[match] = { ...next };
  } else {
    periods.push({ ...next });
  }
  return boundedHistory(periods);
}
