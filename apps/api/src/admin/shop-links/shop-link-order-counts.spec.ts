import {
  shopOrderCountsPipeline,
  shopeeThShopIdOf,
} from './shop-link-order-counts';

describe('shop link order counts (#2835)', () => {
  it('reads Shopee shop id from a shopee.co.th/shop/<id> key', () => {
    expect(shopeeThShopIdOf('shopee.co.th/shop/123456789')).toBe('123456789');
  });

  it.each([
    ['a username link', 'shopee.co.th/xiaomi.thailand'],
    ['another Shopee site', 'shopee.sg/shop/123456789'],
    ['a Lazada shop', 'lazada.co.th/shop/123456'],
    ['a shop path with letters', 'shopee.co.th/shop/12ab'],
    ['a longer path', 'shopee.co.th/shop/123456789/extra'],
    ['a key with www', 'www.shopee.co.th/shop/123456789'],
    ['an empty key', ''],
    ['no key', undefined],
  ])('names no shop for %s', (_label, key) => {
    expect(shopeeThShopIdOf(key)).toBeNull();
  });

  it('counts distinct orders per shop since the given time, any status, and the orders with a same-shop line', () => {
    const since = new Date('2026-09-29T00:00:00.000Z');
    expect(shopOrderCountsPipeline(['111', '222'], since)).toEqual([
      {
        $match: {
          provider_shop_id: { $in: ['111', '222'] },
          datetime_conversion: { $gte: since },
        },
      },
      {
        $group: {
          _id: {
            shop: '$provider_shop_id',
            order: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $type: '$adv_sub1' }, 'string'] },
                    { $ne: ['$adv_sub1', ''] },
                  ],
                },
                '$adv_sub1',
                '$conversion_id',
              ],
            },
          },
          same_shop: {
            $max: { $cond: [{ $eq: ['$provider_same_shop', true] }, 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: '$_id.shop',
          orders: { $sum: 1 },
          same_shop_orders: { $sum: '$same_shop' },
        },
      },
    ]);
  });
});
