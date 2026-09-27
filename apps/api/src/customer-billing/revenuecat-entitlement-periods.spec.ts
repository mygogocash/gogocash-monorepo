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

  describe('product switch inside one continuous membership', () => {
    const spanStart = '2026-01-01T00:00:00.000Z';

    it('closes the monthly period at the upgrade and opens the annual one there', () => {
      // Monthly paid through 2026-02-01; upgraded to annual on 2026-01-20.
      expect(
        mergeRevenueCatEntitlementPeriods(
          [period(spanStart, '2026-02-01T00:00:00.000Z')],
          period(spanStart, '2027-01-20T00:00:00.000Z', 'gogopass_annual_thb'),
          new Date('2026-01-20T00:00:00.000Z'),
        ),
      ).toEqual([
        period(spanStart, '2026-01-20T00:00:00.000Z'),
        period(
          '2026-01-20T00:00:00.000Z',
          '2027-01-20T00:00:00.000Z',
          'gogopass_annual_thb',
        ),
      ]);
    });

    it('extends the post-switch period on later refreshes instead of re-covering the span start', () => {
      const afterSwitch = [
        period(spanStart, '2026-01-20T00:00:00.000Z'),
        period(
          '2026-01-20T00:00:00.000Z',
          '2027-01-20T00:00:00.000Z',
          'gogopass_annual_thb',
        ),
      ];

      // The next refresh still reports the span start; there is no switch.
      expect(
        mergeRevenueCatEntitlementPeriods(
          afterSwitch,
          period(spanStart, '2028-01-20T00:00:00.000Z', 'gogopass_annual_thb'),
        ),
      ).toEqual([
        period(spanStart, '2026-01-20T00:00:00.000Z'),
        period(
          '2026-01-20T00:00:00.000Z',
          '2028-01-20T00:00:00.000Z',
          'gogopass_annual_thb',
        ),
      ]);

      // A refund ends the annual early; the monthly history is unchanged.
      expect(
        mergeRevenueCatEntitlementPeriods(
          afterSwitch,
          period(spanStart, '2026-03-01T00:00:00.000Z', 'gogopass_annual_thb'),
        ),
      ).toEqual([
        period(spanStart, '2026-01-20T00:00:00.000Z'),
        period(
          '2026-01-20T00:00:00.000Z',
          '2026-03-01T00:00:00.000Z',
          'gogopass_annual_thb',
        ),
      ]);
    });

    it('keeps a renewal-time downgrade contiguous when the new purchase lands just after the old end', () => {
      expect(
        mergeRevenueCatEntitlementPeriods(
          [
            period(
              spanStart,
              '2027-01-01T00:00:00.000Z',
              'gogopass_annual_thb',
            ),
          ],
          period(spanStart, '2027-02-01T00:02:00.000Z'),
          new Date('2027-01-01T00:02:00.000Z'),
        ),
      ).toEqual([
        period(spanStart, '2027-01-01T00:00:00.000Z', 'gogopass_annual_thb'),
        period('2027-01-01T00:00:00.000Z', '2027-02-01T00:02:00.000Z'),
      ]);
    });

    it('re-projects a legacy SKU onto its v2 replacement and back again without overlap', () => {
      const legacyToV2 = mergeRevenueCatEntitlementPeriods(
        [period(spanStart, '2026-02-01T00:00:00.000Z')],
        period(
          spanStart,
          '2026-03-01T00:00:00.000Z',
          'gogopass_monthly_thb_v2',
        ),
        new Date('2026-02-01T00:00:00.000Z'),
      );
      expect(legacyToV2).toEqual([
        period(spanStart, '2026-02-01T00:00:00.000Z'),
        period(
          '2026-02-01T00:00:00.000Z',
          '2026-03-01T00:00:00.000Z',
          'gogopass_monthly_thb_v2',
        ),
      ]);

      expect(
        mergeRevenueCatEntitlementPeriods(
          legacyToV2,
          period(
            spanStart,
            '2027-02-10T00:00:00.000Z',
            'gogopass_annual_thb_v2',
          ),
          new Date('2026-02-10T00:00:00.000Z'),
        ),
      ).toEqual([
        period(spanStart, '2026-02-01T00:00:00.000Z'),
        period(
          '2026-02-01T00:00:00.000Z',
          '2026-02-10T00:00:00.000Z',
          'gogopass_monthly_thb_v2',
        ),
        period(
          '2026-02-10T00:00:00.000Z',
          '2027-02-10T00:00:00.000Z',
          'gogopass_annual_thb_v2',
        ),
      ]);
    });

    it('replaces an empty period when the switch lands on its first instant', () => {
      expect(
        mergeRevenueCatEntitlementPeriods(
          [period(spanStart, '2026-02-01T00:00:00.000Z')],
          period(spanStart, '2027-01-01T00:00:00.000Z', 'gogopass_annual_thb'),
          new Date(spanStart),
        ),
      ).toEqual([
        period(spanStart, '2027-01-01T00:00:00.000Z', 'gogopass_annual_thb'),
      ]);
    });

    it.each([
      ['a malformed instant', new Date('not-a-date')],
      ['an instant before the current period starts', new Date('2025-12-01')],
      ['an instant at or after the new period ends', new Date('2027-01-20')],
    ])('falls back to the pre-switch merge for %s', (_label, switchedAt) => {
      const existing = [period(spanStart, '2026-02-01T00:00:00.000Z')];
      const next = period(
        spanStart,
        '2027-01-20T00:00:00.000Z',
        'gogopass_annual_thb',
      );
      expect(
        mergeRevenueCatEntitlementPeriods(existing, next, switchedAt),
      ).toEqual(mergeRevenueCatEntitlementPeriods(existing, next));
    });

    it('never lets one environment or tier close another', () => {
      const sandbox = {
        ...period(spanStart, '2026-02-01T00:00:00.000Z'),
        environment: 'sandbox' as const,
      };
      expect(
        mergeRevenueCatEntitlementPeriods(
          [sandbox],
          period(spanStart, '2027-01-20T00:00:00.000Z', 'gogopass_annual_thb'),
          new Date('2026-01-20T00:00:00.000Z'),
        ),
      ).toEqual([
        sandbox,
        period(spanStart, '2027-01-20T00:00:00.000Z', 'gogopass_annual_thb'),
      ]);
    });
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
