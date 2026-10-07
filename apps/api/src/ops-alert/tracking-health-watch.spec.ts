import {
  TRACKING_HEALTH_DROP_THRESHOLD,
  TRACKING_HEALTH_MIN_TAPS,
  shopsWithTrackingDrop,
  trackingRate,
  type ShopTrackingDay,
} from './tracking-health-watch';

describe('tracking-health-watch (#3133 F2 hook)', () => {
  it('computes orders-per-tap without dividing by zero', () => {
    expect(trackingRate(0, 5)).toBe(0);
    expect(trackingRate(100, 63)).toBeCloseTo(0.63);
  });

  it('flags shops whose rate dropped by the owner bar (83% → 63%)', () => {
    const yesterday: ShopTrackingDay[] = [
      {
        partner: 'involve',
        offer_id: 1,
        shop: 'Shopee',
        taps: 100,
        orders: 83,
        rate: 0.83,
      },
    ];
    const today: ShopTrackingDay[] = [
      {
        partner: 'involve',
        offer_id: 1,
        shop: 'Shopee',
        taps: 100,
        orders: 63,
        rate: 0.63,
      },
    ];

    const drops = shopsWithTrackingDrop(today, yesterday);
    expect(TRACKING_HEALTH_DROP_THRESHOLD).toBe(0.2);
    expect(TRACKING_HEALTH_MIN_TAPS).toBe(20);
    expect(drops).toHaveLength(1);
    expect(drops[0].drop).toBeCloseTo(0.2);
    expect(drops[0].shop).toBe('Shopee');
  });

  it('ignores shops with too few taps yesterday', () => {
    const yesterday: ShopTrackingDay[] = [
      {
        partner: 'involve',
        offer_id: 2,
        shop: 'Tiny',
        taps: 5,
        orders: 5,
        rate: 1,
      },
    ];
    const today: ShopTrackingDay[] = [
      {
        partner: 'involve',
        offer_id: 2,
        shop: 'Tiny',
        taps: 5,
        orders: 0,
        rate: 0,
      },
    ];
    expect(shopsWithTrackingDrop(today, yesterday)).toEqual([]);
  });
});
