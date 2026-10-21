import { reviewedMerchantAuthorities } from './merchant-authorities';
import {
  AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
  isUntaggedAccesstradeRow,
  memberTagUnavailable,
  shopHomeLandingUrl,
} from './member-tag';

/** #3111 — the pieces that keep an AccessTrade link tagged with the member. */
describe('member tag helpers (#3111)', () => {
  const authoritiesFor = (merchant_domains: unknown) =>
    reviewedMerchantAuthorities('accesstrade', {
      merchant_domains,
    } as never).authorities;

  describe('shopHomeLandingUrl', () => {
    it('lands on the shop root domain even when a subdomain sorts first', () => {
      expect(
        shopHomeLandingUrl(
          authoritiesFor(['pages.lazada.co.th', 'lazada.co.th']),
        ),
      ).toBe('https://lazada.co.th/');
    });

    it('falls back to the first reviewed domain when none is a root domain', () => {
      expect(
        shopHomeLandingUrl(
          authoritiesFor(['shop.example.com', 'm.example.com']),
        ),
      ).toBe('https://shop.example.com/');
    });

    it('has no landing page for an offer with no reviewed domain', () => {
      expect(shopHomeLandingUrl(authoritiesFor(undefined))).toBeNull();
      expect(shopHomeLandingUrl(authoritiesFor([]))).toBeNull();
      expect(shopHomeLandingUrl(authoritiesFor(['not a domain']))).toBeNull();
    });

    it('never builds a landing page from a non-https or unsafe authority', () => {
      expect(
        shopHomeLandingUrl(['http://lazada.co.th', 'https://127.0.0.1']),
      ).toBeNull();
    });
  });

  describe('isUntaggedAccesstradeRow', () => {
    it('flags an AccessTrade row with no landing page (a quicklink)', () => {
      expect(isUntaggedAccesstradeRow({ source: 'accesstrade' })).toBe(true);
      expect(
        isUntaggedAccesstradeRow({
          source: 'accesstrade',
          destination_url: '',
        }),
      ).toBe(true);
    });

    it('keeps an AccessTrade creative row and every other network', () => {
      expect(
        isUntaggedAccesstradeRow({
          source: 'accesstrade',
          destination_url: 'https://lazada.co.th/',
        }),
      ).toBe(false);
      expect(isUntaggedAccesstradeRow({ source: 'involve' })).toBe(false);
      expect(isUntaggedAccesstradeRow({ source: 'optimise' })).toBe(false);
    });
  });

  it('refuses as 422 with a stable code', () => {
    const error = memberTagUnavailable();
    expect(error.getStatus()).toBe(422);
    expect(error.getResponse()).toMatchObject({
      code: AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
    });
    expect(AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE).toBe(
      'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
    );
  });
});
