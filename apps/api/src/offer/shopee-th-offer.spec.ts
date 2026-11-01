import { isShopeeThOffer } from './shopee-th-offer';

describe('isShopeeThOffer (#4938)', () => {
  it('matches a reviewed shopee.co.th merchant domain', () => {
    expect(
      isShopeeThOffer({
        offer_name: 'Anything',
        merchant_domains: ['shopee.co.th', 'seller.shopee.co.th'],
      }),
    ).toBe(true);
  });

  it('matches the offer name when domains are absent', () => {
    expect(isShopeeThOffer({ offer_name: 'Shopee TH - CPS' })).toBe(true);
    expect(isShopeeThOffer({ offer_name: 'Shopee TH (KOL) - CPS' })).toBe(true);
  });

  it('leaves other shops alone', () => {
    expect(
      isShopeeThOffer({
        offer_name: 'Lazada TH - CPS',
        merchant_domains: ['www.lazada.co.th'],
      }),
    ).toBe(false);
    expect(
      isShopeeThOffer({
        offer_name: 'Shopee SG',
        merchant_domains: ['shopee.sg'],
      }),
    ).toBe(false);
    expect(isShopeeThOffer({})).toBe(false);
  });
});
