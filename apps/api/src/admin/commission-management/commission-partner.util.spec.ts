import {
  bestPercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatPartnerRateLabels,
  resolveAppDeeplinkBestRatePercent,
  reversePlatformFeeForDeeplink,
} from './commission-partner.util';

describe('commission-partner.util', () => {
  it('resolveAppDeeplinkBestRatePercent > given store and stale feed Max > prefers reverse(store)', () => {
    expect(
      resolveAppDeeplinkBestRatePercent({
        commissions: [{ Commission: '7%' }, { Commission: '14%' }],
        commissionStore: 21,
        feePercent: 30,
      }),
    ).toBe(30);
  });

  it('resolveAppDeeplinkBestRatePercent > given no store > falls back to commissions max', () => {
    expect(
      resolveAppDeeplinkBestRatePercent({
        commissions: [{ Commission: '7%' }, { Commission: '14%' }],
        commissionStore: 0,
        feePercent: 30,
      }),
    ).toBe(14);
  });

  it('reversePlatformFeeForDeeplink > given 21 at 30% fee > returns 30', () => {
    expect(reversePlatformFeeForDeeplink(21, 30)).toBe(30);
  });

  it('bestPercentFromPartnerRates > given Involve-style commission rows > returns highest percent', () => {
    const commissions = [
      { Commission: '3.5%' },
      { Commission: '8.25%' },
      { 'New users': '5%' },
    ];
    expect(bestPercentFromPartnerRates(commissions)).toBe(8.25);
  });

  it('bestPercentFromPartnerRates > given a range string > returns the upper bound percent', () => {
    expect(
      bestPercentFromPartnerRates([
        { 'Successful Sales (refer to offer description)': '0.49% - 1.47%' },
      ]),
    ).toBe(1.47);
  });

  it('formatPartnerRateLabels > given mixed rows > flattens to display strings', () => {
    expect(
      formatPartnerRateLabels([{ Commission: '3.5%' }, 'Flat 10 THB']),
    ).toEqual(['3.5%', 'Flat 10 THB']);
  });

  // Every link this surface ever generated was dead on arrival, on two counts
  // (docs/superpowers/plans/2026-07-25-branded-shop-urls.md): `gogocash.app` is
  // absent from `associatedDomains`/`intentFilters` in apps/app/app.config.js,
  // so the OS never hands it to the app, and there is no `open/` route, so a
  // browser lands on not-found. `app.gogocash.co/shop/:offerId` is the pair the
  // app actually serves today — it is the route the #1359 session was sitting on
  // when it was captured.
  //
  // Keying on `_id` rather than `lookup_value` also drops a live collision:
  // `lookup_value` is operator-supplied, and production has offers carrying the
  // tracking model (`cps`) in it, so every CPS offer resolved to the same URL.
  it('buildSuggestedAppDeeplink > given offer context > builds an app.gogocash.co shop URL with rate', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [{ Commission: '7%' }],
      commissionStore: 5,
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 7,
    });
    expect(url).toContain('https://app.gogocash.co/shop/abc123');
    expect(url).not.toContain('gogocash.app');
    expect(url).not.toContain('/open/offer/');
    expect(url).toContain('bestRate=7');
    expect(url).toContain('affNetwork=involve_asia');
  });

  it('buildSuggestedAppDeeplink > given offers sharing a lookup_value > still builds distinct URLs', () => {
    const base = {
      lookupValue: 'cps',
      currency: 'USD',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 5,
    };
    const first = buildSuggestedAppDeeplink({ ...base, offerId: 'offer_one' });
    const second = buildSuggestedAppDeeplink({ ...base, offerId: 'offer_two' });

    expect(first).not.toEqual(second);
    expect(first).toContain('/shop/offer_one');
    expect(second).toContain('/shop/offer_two');
  });

  // #517/#518 — the admin and API generators diverged: the admin one emitted a
  // `store=` param for the selected advertiser line, the API one had no store
  // parameter at all. Shipping either side alone bakes the divergence into
  // offer.app_deeplink, so both now build the identical URL.
  //
  // `global` is the sentinel for "no specific advertiser line" and is omitted,
  // matching apps/admin/src/lib/offerDeeplink.ts.
  it('buildSuggestedAppDeeplink > given a deeplink store id > appends store=', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [{ Commission: '7%' }],
      commissionStore: 5,
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 7,
      deeplinkStoreId: 'shopee_cps_new',
    });
    expect(url).toContain('store=shopee_cps_new');
  });

  it('buildSuggestedAppDeeplink > given the global sentinel > omits store=', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 7,
      deeplinkStoreId: 'global',
    });
    expect(url).not.toContain('store=');
  });

  it('buildSuggestedAppDeeplink > given no store id > omits store= (unchanged)', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 7,
    });
    expect(url).not.toContain('store=');
  });
});
