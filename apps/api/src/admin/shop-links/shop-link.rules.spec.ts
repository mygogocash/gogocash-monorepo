import { isUnverifiedProductDeeplinkRequest } from 'src/affiliate/product-deeplink-policy';

import {
  marketplaceHost,
  parseShopUrl,
  programmeCoversShop,
  validateXtraWindow,
} from './shop-link.rules';

describe('shop link rules (#2835)', () => {
  describe('marketplaceHost', () => {
    it('names the one country site of each marketplace', () => {
      expect(marketplaceHost('shopee', 'TH')).toBe('shopee.co.th');
      expect(marketplaceHost('lazada', 'PH')).toBe('lazada.com.ph');
      expect(marketplaceHost('shopee', 'US')).toBeNull();
    });
  });

  describe('parseShopUrl', () => {
    it('accepts a Shopee TH shop page by username and drops the query', () => {
      expect(
        parseShopUrl('https://shopee.co.th/xiaomi.thailand?smtt=0.0.9', {
          marketplace: 'shopee',
          country: 'TH',
        }),
      ).toEqual({
        ok: true,
        url: 'https://shopee.co.th/xiaomi.thailand',
        key: 'shopee.co.th/xiaomi.thailand',
        host: 'shopee.co.th',
      });
    });

    it('accepts a Shopee /shop/<id> page and a www host', () => {
      const parsed = parseShopUrl('https://www.shopee.co.th/shop/12345678/', {
        marketplace: 'shopee',
        country: 'TH',
      });
      expect(parsed).toMatchObject({
        ok: true,
        url: 'https://www.shopee.co.th/shop/12345678',
        key: 'shopee.co.th/shop/12345678',
      });
    });

    it('accepts a Lazada /shop/<slug> page', () => {
      expect(
        parseShopUrl('https://www.lazada.co.th/shop/xiaomi/?path=index.htm', {
          marketplace: 'lazada',
          country: 'TH',
        }),
      ).toMatchObject({
        ok: true,
        url: 'https://www.lazada.co.th/shop/xiaomi',
        key: 'lazada.co.th/shop/xiaomi',
      });
    });

    it('treats the same shop typed in another case as the same key', () => {
      const a = parseShopUrl('https://shopee.co.th/XiaoMi.Thailand', {
        marketplace: 'shopee',
        country: 'TH',
      });
      const b = parseShopUrl('https://www.shopee.co.th/xiaomi.thailand/', {
        marketplace: 'shopee',
        country: 'TH',
      });
      expect(a.ok && b.ok && a.key === b.key).toBe(true);
    });

    it.each([
      ['not a URL', 'shopee shop', /full link/i],
      ['http, not https', 'http://shopee.co.th/xiaomi', /https/i],
      ['another country site', 'https://shopee.sg/xiaomi', /shopee\.co\.th/i],
      ['another marketplace', 'https://www.lazada.co.th/shop/x', /shopee/i],
      ['a short link', 'https://shp.ee/abc123', /shopee\.co\.th/i],
      ['a share host', 'https://s.shopee.co.th/abc', /shopee\.co\.th/i],
      [
        'a Shopee product page',
        'https://shopee.co.th/Phone-i.12345.67890',
        /product/i,
      ],
      [
        'a Shopee /product page',
        'https://shopee.co.th/product/12345/67890',
        /product/i,
      ],
      ['the home page', 'https://shopee.co.th/', /shop's own page/i],
      ['a search page', 'https://shopee.co.th/search', /shop's own page/i],
      ['a mall landing page', 'https://shopee.co.th/mall', /shop's own page/i],
      [
        'a deep path',
        'https://shopee.co.th/xiaomi/category/1',
        /shop's own page/i,
      ],
      ['embedded credentials', 'https://u:p@shopee.co.th/xiaomi', /full link/i],
    ])('refuses %s', (_label, url, message) => {
      const parsed = parseShopUrl(url, {
        marketplace: 'shopee',
        country: 'TH',
      });
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? '' : parsed.reason).toMatch(message);
    });

    it.each([
      [
        'a Lazada product page',
        'https://www.lazada.co.th/products/x-i123-s456.html',
      ],
      ['the Lazada home page', 'https://www.lazada.co.th/'],
      ['a Lazada shop with extra path', 'https://www.lazada.co.th/shop/x/y'],
    ])('refuses %s', (_label, url) => {
      expect(
        parseShopUrl(url, { marketplace: 'lazada', country: 'TH' }).ok,
      ).toBe(false);
    });

    // #3130: a shop link is never a partner link. Only the shop page is
    // stored; the member-tagged mint turns it into a tracking link per tap.
    it.each([
      ['an Involve tracking link', 'https://invl.me/clnabc1'],
      ['an Involve short link', 'https://invl.us/abc'],
      ['a Shopee affiliate short link', 'https://shope.ee/abc123'],
      ['an AccessTrade link', 'https://atth.me/abc'],
    ])('refuses %s, so no untagged partner link is ever stored', (_l, url) => {
      const parsed = parseShopUrl(url, {
        marketplace: 'shopee',
        country: 'TH',
      });
      expect(parsed.ok).toBe(false);
    });

    it.each([
      'https://shopee.co.th/xiaomi.thailand',
      'https://www.shopee.co.th/shop/12345678',
    ])(
      'stores %s in a form the Shopee TH 5031 mint does not refuse as a product page',
      (raw) => {
        const parsed = parseShopUrl(raw, {
          marketplace: 'shopee',
          country: 'TH',
        });
        expect(parsed.ok).toBe(true);
        expect(
          isUnverifiedProductDeeplinkRequest({
            source: 'involve',
            offerId: 5031,
            merchantId: 103877,
            targetUrl: parsed.url,
          }),
        ).toBe(false);
      },
    );

    it('refuses a country the marketplace has no site for', () => {
      const parsed = parseShopUrl('https://shopee.co.th/xiaomi', {
        marketplace: 'shopee',
        country: 'US',
      });
      expect(parsed).toEqual({
        ok: false,
        reason: 'Shopee has no site for US.',
      });
    });
  });

  describe('programmeCoversShop', () => {
    const shopeeTh = {
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      countries_iso: ['TH'],
      merchant_domains: ['shopee.co.th'],
    };

    it('passes a programme for the same country whose domains include the shop site', () => {
      expect(programmeCoversShop(shopeeTh, 'TH', 'www.shopee.co.th')).toEqual({
        ok: true,
      });
    });

    it('refuses a programme for another country', () => {
      const res = programmeCoversShop(
        { ...shopeeTh, countries_iso: ['SG'] },
        'TH',
        'shopee.co.th',
      );
      expect(res).toEqual({
        ok: false,
        reason: 'Shopee TH - CPS does not cover TH. Pick a programme for TH.',
      });
    });

    it('refuses a programme whose domains do not include the shop site', () => {
      const res = programmeCoversShop(
        { ...shopeeTh, merchant_domains: ['lazada.co.th'] },
        'TH',
        'shopee.co.th',
      );
      expect(res.ok).toBe(false);
      expect(res.ok ? '' : res.reason).toMatch(
        /Add shopee\.co\.th to the merchant domains of Shopee TH - CPS/,
      );
    });

    it('refuses a programme with no merchant domains at all (the mint would refuse the link)', () => {
      const res = programmeCoversShop(
        { ...shopeeTh, merchant_domains: undefined },
        'TH',
        'shopee.co.th',
      );
      expect(res.ok).toBe(false);
    });

    // #2874: the mint's liveness rule (ACTIVE_OFFER_FILTER) refuses a
    // programme whose partner terms forbid cashback, so no shop may use one.
    it('refuses a programme whose partner does not allow cashback', () => {
      const res = programmeCoversShop(
        { ...shopeeTh, offer_name: 'Shopee TH - KOL', cashback_allowed: false },
        'TH',
        'shopee.co.th',
      );
      expect(res).toEqual({
        ok: false,
        reason:
          "Shopee TH - KOL does not allow cashback under the partner's terms, so shops cannot go through it.",
      });
      expect(
        programmeCoversShop(
          { ...shopeeTh, cashback_allowed: true },
          'TH',
          'shopee.co.th',
        ).ok,
      ).toBe(true);
    });

    it('does not accept a look-alike domain as the shop site', () => {
      const res = programmeCoversShop(
        { ...shopeeTh, merchant_domains: ['co.th'] },
        'TH',
        'shopee.co.th',
      );
      expect(res.ok).toBe(false);
    });
  });

  describe('validateXtraWindow', () => {
    it('allows no dates, one date, or an end after the start', () => {
      expect(validateXtraWindow(null, null)).toBeNull();
      expect(validateXtraWindow(null, new Date('2026-10-31'))).toBeNull();
      expect(
        validateXtraWindow(new Date('2026-10-01'), new Date('2026-10-31')),
      ).toBeNull();
    });

    it('refuses an end before the start', () => {
      expect(
        validateXtraWindow(new Date('2026-10-31'), new Date('2026-10-01')),
      ).toBe('The Xtra end date must be on or after the start date.');
    });
  });
});
