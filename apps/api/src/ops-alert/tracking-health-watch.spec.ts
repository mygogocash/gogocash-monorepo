import {
  isTrackingRatioDrop,
  ordersPerClickRatio,
  shopsWithTrackingDrop,
} from './tracking-health-watch';

describe('tracking-health-watch (#3133 F2 hooks)', () => {
  it('ordersPerClickRatio returns null when clicks are zero', () => {
    expect(ordersPerClickRatio(0, 5)).toBeNull();
    expect(ordersPerClickRatio(-1, 5)).toBeNull();
  });

  it('ordersPerClickRatio returns orders/clicks', () => {
    expect(ordersPerClickRatio(100, 63)).toBeCloseTo(0.63);
  });

  it('isTrackingRatioDrop detects a relative drop', () => {
    expect(
      isTrackingRatioDrop({
        baseline: 0.83,
        current: 0.63,
        dropFraction: 0.2,
      }),
    ).toBe(true);
    expect(
      isTrackingRatioDrop({
        baseline: 0.83,
        current: 0.8,
        dropFraction: 0.2,
      }),
    ).toBe(false);
  });

  it('shopsWithTrackingDrop lists only shops that dropped', () => {
    const shops = shopsWithTrackingDrop({
      dropFraction: 0.2,
      baseline: [
        {
          source: 'involve',
          offer_id: 1,
          shop: 'Shopee',
          clicks: 100,
          orders: 83,
        },
        {
          source: 'involve',
          offer_id: 2,
          shop: 'Lazada',
          clicks: 50,
          orders: 40,
        },
      ],
      current: [
        {
          source: 'involve',
          offer_id: 1,
          shop: 'Shopee',
          clicks: 100,
          orders: 63,
        },
        {
          source: 'involve',
          offer_id: 2,
          shop: 'Lazada',
          clicks: 50,
          orders: 38,
        },
      ],
    });
    expect(shops).toHaveLength(1);
    expect(shops[0].shop).toBe('Shopee');
  });
});
