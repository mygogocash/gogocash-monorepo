import {
  AFFILIATE_DESTINATION_UNVERIFIED_CODE,
  isUnverifiedProductDeeplinkRequest,
} from './product-deeplink-policy';

describe('product deeplink policy', () => {
  const campaign = {
    source: 'involve',
    offerId: 5031,
    merchantId: 103877,
  };

  it.each([
    'https://shopee.co.th/opaanlp/12700335/43081183143',
    'https://shopee.co.th/opaanlp/33910323/46611519741',
    'https://shopee.co.th/product/33910323/46611519741',
    'https://shopee.co.th/AngelBrabra-i.33910323.46611519741',
    'https://s.shopee.co.th/3LPkLZg1iP',
    'https://th.shp.ee/opaque-token',
  ])(
    'temporarily allows the #2254 dogfood campaign product destination %s',
    (targetUrl) => {
      expect(
        isUnverifiedProductDeeplinkRequest({ ...campaign, targetUrl }),
      ).toBe(false);
    },
  );

  it('keeps a shop-level click available', () => {
    expect(
      isUnverifiedProductDeeplinkRequest({
        ...campaign,
        targetUrl: 'https://shopee.co.th/opaanlp',
      }),
    ).toBe(false);
  });

  it('does not block a different campaign without device failure evidence', () => {
    expect(
      isUnverifiedProductDeeplinkRequest({
        ...campaign,
        offerId: 5030,
        merchantId: 103876,
        targetUrl: 'https://shopee.co.th/opaanlp/33910323/46611519741',
      }),
    ).toBe(false);
  });

  it('rejects Shopee lookalike hosts from the product classifier', () => {
    expect(
      isUnverifiedProductDeeplinkRequest({
        ...campaign,
        targetUrl:
          'https://shopee.co.th.evil.example/opaanlp/33910323/46611519741',
      }),
    ).toBe(false);
  });

  it('exports the stable client contract code', () => {
    expect(AFFILIATE_DESTINATION_UNVERIFIED_CODE).toBe(
      'AFFILIATE_DESTINATION_UNVERIFIED',
    );
  });
});
