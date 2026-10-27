import { checkShopNowUrl, SHOP_NOW_URL_MAX_LENGTH } from './shop-now-url';

describe('Shop now page check (#3054)', () => {
  const tiktok = {
    source: 'involve',
    offer_id: 5005,
    merchant_id: 103851,
    tracking_link: 'https://invl.us/c/5005',
    merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
  };
  const productPage =
    'https://shop.tiktok.com/view/product/1729384756102938475?region=TH';

  it('accepts a product page on a reviewed merchant domain', () => {
    expect(checkShopNowUrl(productPage, tiktok)).toEqual({
      ok: true,
      url: productPage,
    });
  });

  it('accepts a subdomain of a reviewed domain and returns the canonical link', () => {
    expect(
      checkShopNowUrl(
        '  https://WWW.TikTok.com/view/product/1729384756102938475  ',
        tiktok,
      ),
    ).toEqual({
      ok: true,
      url: 'https://www.tiktok.com/view/product/1729384756102938475',
    });
  });

  it.each([
    ['a store page', 'https://www.tiktok.com/@gogocash.shop'],
    ['a campaign page', 'https://shop.tiktok.com/campaign/1111-sale'],
    ['a shop page', 'https://shop.tiktok.com/shop/gogocash'],
    ['a share link on a subdomain', 'https://vt.tiktok.com/ZS123abc/'],
    ['the merchant home page', 'https://www.tiktok.com/'],
  ])(
    'accepts %s on a reviewed domain, because any page of the programme may be the Shop now page',
    (_label, value) => {
      expect(checkShopNowUrl(value, tiktok)).toMatchObject({ ok: true });
    },
  );

  it('accepts a legacy Involve row that has no source field', () => {
    const { source: _source, ...legacy } = tiktok;
    expect(checkShopNowUrl(productPage, legacy)).toMatchObject({ ok: true });
  });

  it.each([
    ['not a link', 'shop.tiktok.com/view/product/1'],
    ['plain http', 'http://shop.tiktok.com/view/product/1729384756102938475'],
    [
      'embedded credentials',
      'https://user:pass@shop.tiktok.com/view/product/1729384756102938475',
    ],
    ['a script scheme', 'javascript:alert(1)'],
  ])('refuses %s', (_label, value) => {
    expect(checkShopNowUrl(value, tiktok)).toEqual({
      ok: false,
      reason: expect.stringContaining('https://'),
    });
  });

  it('refuses a public IPv4 host even when the reviewed domains name that address', () => {
    expect(
      checkShopNowUrl(
        'https://93.184.216.34/view/product/1729384756102938475',
        {
          ...tiktok,
          merchant_domains: ['93.184.216.34'],
        },
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('IP address'),
    });
  });

  it('refuses an IPv6 host', () => {
    expect(
      checkShopNowUrl(
        'https://[2001:db8::1]/view/product/1729384756102938475',
        tiktok,
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('IP address'),
    });
  });

  it('refuses a link longer than the mint accepts', () => {
    const long = `${productPage}&pad=${'x'.repeat(SHOP_NOW_URL_MAX_LENGTH)}`;
    expect(checkShopNowUrl(long, tiktok)).toEqual({
      ok: false,
      reason: expect.stringContaining(`${SHOP_NOW_URL_MAX_LENGTH}`),
    });
  });

  it('refuses a host outside the reviewed merchant domains and names it', () => {
    expect(
      checkShopNowUrl(
        'https://shop.example.com/view/product/1729384756102938475',
        tiktok,
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('shop.example.com'),
    });
  });

  it('refuses when the offer has no reviewed merchant domains', () => {
    expect(
      checkShopNowUrl(productPage, { ...tiktok, merchant_domains: [] }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('merchant website domains'),
    });
  });

  it.each([
    ['an Involve smart link', 'https://invl.me/clk123abc'],
    ['the Involve offer tracking link', 'https://invl.us/c/5005?aff_id=11442'],
    ['an AccessTrade redirect', 'https://atth.me/abc123'],
    ['an Impact redirect', 'https://sjv.io/c/123/456/789'],
    [
      'an Impact account click link on a merchant domain',
      'https://shop.tiktok.com/c/6999675/111/222',
    ],
    ['an Optimise tracking link', 'https://omgt1.com/c/123'],
  ])(
    'refuses %s, which is a partner tracking link and not a merchant page',
    (_label, value) => {
      expect(checkShopNowUrl(value, tiktok)).toEqual({
        ok: false,
        reason: expect.stringContaining('tracking link'),
      });
    },
  );

  it.each(['involve', 'optimise', 'accesstrade', 'impact'])(
    'refuses a partner tracking link on a %s row',
    (source) => {
      expect(
        checkShopNowUrl('https://atth.me/abc123', { ...tiktok, source }),
      ).toEqual({
        ok: false,
        reason: expect.stringContaining('tracking link'),
      });
    },
  );

  it('refuses a link that carries member attribution parameters', () => {
    expect(
      checkShopNowUrl(`${productPage}&aff_sub=user_id:abc`, tiktok),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('aff_sub'),
    });
  });

  it('refuses a manual offer, whose Shop now opens its own tracking link', () => {
    expect(
      checkShopNowUrl(productPage, { ...tiktok, source: 'manual' }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('manual'),
    });
  });

  it('refuses a Shopee product page on the campaign that failed device tests', () => {
    expect(
      checkShopNowUrl('https://shopee.co.th/product/12700335/43081183143', {
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        tracking_link: 'https://invol.co/c/5031',
        merchant_domains: ['shopee.co.th'],
      }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('#2254'),
    });
  });
});
