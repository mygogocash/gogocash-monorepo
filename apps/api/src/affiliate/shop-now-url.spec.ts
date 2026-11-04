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
  const shopee = {
    source: 'involve',
    offer_id: 5006,
    merchant_id: 103002,
    tracking_link: 'https://invol.co/c/5006',
    merchant_domains: ['shopee.co.th'],
  };

  const lazada = {
    source: 'involve',
    offer_id: 4648,
    merchant_id: 101504,
    tracking_link: 'https://invl.us/c/4648',
    merchant_domains: ['lazada.co.th'],
  };
  const lazadaPage =
    'https://www.lazada.co.th/products/sample-item-i123456789.html?spm=a2o4m.home';

  it('accepts a Lazada product page with its ordinary page parameters', () => {
    expect(checkShopNowUrl(lazadaPage, lazada)).toEqual({
      ok: true,
      url: lazadaPage,
    });
  });

  it.each([
    ['a Lazada share link', 'https://s.lazada.co.th/s.abcde', lazada],
    [
      'a TikTok share link written with www.',
      'https://www.vt.tiktok.com/ZS123abc/',
      tiktok,
    ],
  ])('refuses %s, which is a share or short link', (_label, value, offer) => {
    expect(checkShopNowUrl(value, offer)).toEqual({
      ok: false,
      reason: expect.stringContaining('share or short link'),
    });
  });

  it.each([
    [
      'a Lazada tracking id',
      `${lazadaPage}&laz_trackid=2:mm_150050845_51350205_2010350205`,
    ],
    [
      'a Lazada affiliate click tag',
      `${lazadaPage}&exlaz=d_1:mm_150050845_51350205_2010350205::12:`,
    ],
    [
      'a Lazada marketing tracking id',
      `${lazadaPage}&mkttid=clkgg6w5k1fvfo2sn6q3ol`,
    ],
  ])('refuses a Lazada page carrying %s', (_label, value) => {
    expect(checkShopNowUrl(value, lazada)).toEqual({
      ok: false,
      reason: expect.stringContaining('tracking parameters'),
    });
  });

  it.each([
    [
      'in the fragment',
      'https://shopee.co.th/universal-link#redir=https%3A%2F%2Finvl.me%2Fclk123',
    ],
    ['in the path', 'https://shopee.co.th/r/https%3A%2F%2Finvl.me%2Fclk123'],
  ])(
    'refuses a Shopee link that wraps another web link %s',
    (_label, value) => {
      expect(checkShopNowUrl(value, shopee)).toEqual({
        ok: false,
        reason: expect.stringContaining('Paste the merchant page itself'),
      });
    },
  );

  it('refuses a Lazada affiliate click link, which is a partner short link', () => {
    expect(
      checkShopNowUrl('https://c.lazada.co.th/t/c.abc123', lazada),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('share or short link'),
    });
  });

  it('stores the page without its fragment, which only scripts on the page read', () => {
    expect(checkShopNowUrl(`${productPage}#reviews`, tiktok)).toEqual({
      ok: true,
      url: productPage,
    });
  });

  it('accepts a fragment that starts with ! but not /, and drops it', () => {
    expect(checkShopNowUrl(`${productPage}#!reviews`, tiktok)).toEqual({
      ok: true,
      url: productPage,
    });
  });

  it.each([
    [
      'a hash-routed page',
      'https://shop.tiktok.com/#/view/product/1729384756102938475',
    ],
    [
      'a bang hash-routed page',
      'https://shop.tiktok.com/#!/view/product/1729384756102938475',
    ],
    [
      'a hash-routed page whose route is percent-encoded',
      'https://shop.tiktok.com/#%2Fview%2Fproduct%2F1729384756102938475',
    ],
  ])(
    'refuses %s, because the stored page drops the fragment that holds it',
    (_label, value) => {
      expect(checkShopNowUrl(value, tiktok)).toEqual({
        ok: false,
        reason:
          "This page lives after the # in the link, which is not stored. Paste the page's own link.",
      });
    },
  );

  // #3054: a hash route is refused only on the site root, where the
  // page sits in the fragment. On a page path the page is in the path, so the
  // fragment (a variant state, a bare `#/`) is dropped and the page is stored.
  it.each([
    [
      'a PrestaShop variant state fragment',
      'https://shop.tiktok.com/view/product/1729384756102938475#/1-size-s/8-color-white',
    ],
    [
      'a bare hash slash',
      'https://shop.tiktok.com/view/product/1729384756102938475#/',
    ],
    [
      'a bang route',
      'https://shop.tiktok.com/view/product/1729384756102938475#!/1-size-s',
    ],
    [
      'an encoded route',
      'https://shop.tiktok.com/view/product/1729384756102938475#%2F1-size-s%2F8-color-white',
    ],
  ])(
    'accepts %s on a product page, and stores the page without the fragment',
    (_label, value) => {
      expect(checkShopNowUrl(value, tiktok)).toEqual({
        ok: true,
        url: 'https://shop.tiktok.com/view/product/1729384756102938475',
      });
    },
  );

  it.each([
    [
      'as a bare query key',
      'https://shopee.co.th/x?https%3A%2F%2Finvl.me%2Fclk123',
    ],
    [
      'written with backslashes in a query value',
      'https://shopee.co.th/universal-link?redir=%5C%5Cinvl.me%2Fclk123',
    ],
    [
      'in a path that also carries a malformed escape',
      'https://shopee.co.th/r/https%3A%2F%2Finvl.me%2Fclk123/50%-off',
    ],
    [
      'in the path with one slash after the scheme',
      'https://shopee.co.th/r/https:/invl.me/clk123',
    ],
    [
      'in the path as an encoded protocol-relative link',
      'https://shopee.co.th/r/%2F%2Finvl.me%2Fclk123',
    ],
  ])(
    'refuses a Shopee link that carries another web link %s',
    (_label, value) => {
      expect(checkShopNowUrl(value, shopee)).toEqual({
        ok: false,
        reason: expect.stringContaining('Paste the merchant page itself'),
      });
    },
  );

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

  it.each([
    [
      'a TikTok share link on vt.tiktok.com',
      'https://vt.tiktok.com/ZS123abc/',
      tiktok,
    ],
    [
      'a TikTok share link on vm.tiktok.com',
      'https://vm.tiktok.com/ZS123abc/',
      tiktok,
    ],
    [
      'a Shopee share link on s.shopee.co.th',
      'https://s.shopee.co.th/3LPkLZg1iP',
      shopee,
    ],
    ['a Shopee short link on shp.ee', 'https://shp.ee/abc123', shopee],
  ])(
    'refuses %s, because a share or short link cannot be judged as written',
    (_label, value, offer) => {
      expect(checkShopNowUrl(value, offer)).toEqual({
        ok: false,
        reason: expect.stringContaining('Paste the merchant page itself'),
      });
    },
  );

  it.each([
    [
      'a Shopee universal link that redirects to a partner link',
      'https://shopee.co.th/universal-link?redir=https%3A%2F%2Finvl.me%2Fclk123',
      shopee,
    ],
    [
      'a TikTok page that redirects to another web link',
      `${productPage}&return=https%3A%2F%2Fexample.com%2F`,
      tiktok,
    ],
    [
      'a Shopee link whose redirect is encoded twice',
      'https://shopee.co.th/universal-link?redir=https%253A%252F%252Finvl.me%252Fclk123',
      shopee,
    ],
    [
      'a Shopee link whose redirect is protocol-relative',
      'https://shopee.co.th/universal-link?redir=%2F%2Finvl.me%2Fclk123',
      shopee,
    ],
  ])(
    'refuses %s, because a query value is another web link',
    (_label, value, offer) => {
      expect(checkShopNowUrl(value, offer)).toEqual({
        ok: false,
        reason: expect.stringContaining('Paste the merchant page itself'),
      });
    },
  );

  it.each([
    [
      'a Shopee utm_source from an affiliate network',
      'https://shopee.co.th/gogocash?utm_source=an_15123456789',
      shopee,
    ],
    [
      'a Shopee af_siteid',
      'https://shopee.co.th/gogocash?af_siteid=an_15123456789',
      shopee,
    ],
    [
      'a Shopee pid of affiliates',
      'https://shopee.co.th/gogocash?pid=affiliates',
      shopee,
    ],
    ['an Impact irclickid', `${productPage}&irclickid=abc123`, tiktok],
  ])(
    'refuses %s, which carries another publisher attribution',
    (_label, value, offer) => {
      expect(checkShopNowUrl(value, offer)).toEqual({
        ok: false,
        reason: expect.stringContaining('Paste the merchant page itself'),
      });
    },
  );

  it.each([
    [
      'a Shopee utm_source that is not a network id',
      'https://shopee.co.th/gogocash?utm_source=line',
    ],
    [
      'a Shopee pid that is not affiliates',
      'https://shopee.co.th/gogocash?pid=gogocash',
    ],
  ])(
    'accepts %s, because only the affiliate values are refused',
    (_label, value) => {
      expect(checkShopNowUrl(value, shopee)).toMatchObject({ ok: true });
    },
  );

  it('refuses an Impact click path on any account, not only the GoGoCash account', () => {
    expect(
      checkShopNowUrl('https://shop.tiktok.com/c/1234567/111/222', tiktok),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('Paste the merchant page itself'),
    });
  });

  it('refuses a link that is short as pasted but longer than the mint accepts once stored', () => {
    const pasted = `https://shop.tiktok.com/th/${'ก'.repeat(250)}`;
    expect(pasted.length).toBeLessThanOrEqual(SHOP_NOW_URL_MAX_LENGTH);
    expect(checkShopNowUrl(pasted, tiktok)).toEqual({
      ok: false,
      reason: expect.stringContaining(`${SHOP_NOW_URL_MAX_LENGTH}`),
    });
  });

  it('refuses a non-default port', () => {
    expect(
      checkShopNowUrl(
        'https://shop.tiktok.com:8443/view/product/1729384756102938475',
        tiktok,
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('port'),
    });
  });

  it('accepts the default https port and stores the link without it', () => {
    expect(
      checkShopNowUrl(
        'https://shop.tiktok.com:443/view/product/1729384756102938475?region=TH',
        tiktok,
      ),
    ).toEqual({ ok: true, url: productPage });
  });
});
