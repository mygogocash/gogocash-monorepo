import { Types } from 'mongoose';
import { mergeRevenueCatEntitlementPeriods } from './revenuecat-entitlement-periods';

const tierId = new Types.ObjectId('65f0c0ffee1234567890abce');

function period(
  start: string,
  end: string,
  productId = 'gogopass_monthly_thb',
) {
  return {
    end_date: new Date(end),
    entitlement_id: 'gogopass',
    environment: 'production' as const,
    product_id: productId,
    start_date: new Date(start),
    tier_id: tierId,
  };
}

describe('mergeRevenueCatEntitlementPeriods', () => {
  it('extends one continuous entitlement period without duplicating it', () => {
    expect(
      mergeRevenueCatEntitlementPeriods(
        [period('2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')],
        period('2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'),
      ),
    ).toEqual([period('2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')]);
  });

  it('preserves a lapse as two non-overlapping historical periods', () => {
    expect(
      mergeRevenueCatEntitlementPeriods(
        [period('2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')],
        period('2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'),
      ),
    ).toEqual([
      period('2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
      period('2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'),
    ]);
  });

  it('splits a product change and keeps only the latest 120 periods', () => {
    const historical = Array.from({ length: 120 }, (_, index) =>
      period(
        `2025-01-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
        `2025-01-${String((index % 28) + 1).padStart(2, '0')}T12:00:00.000Z`,
        `historical-${index}`,
      ),
    );
    const latest = period(
      '2026-03-01T00:00:00.000Z',
      '2027-03-01T00:00:00.000Z',
      'gogopass_annual_thb',
    );

    const merged = mergeRevenueCatEntitlementPeriods(historical, latest);

    expect(merged).toHaveLength(120);
    expect(merged[merged.length - 1]).toEqual(latest);
    expect(merged).not.toContainEqual(historical[0]);
  });
});
