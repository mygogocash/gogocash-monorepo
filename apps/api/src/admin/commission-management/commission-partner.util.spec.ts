import { memberCeiling } from 'src/offer/member-rate-rule';

import {
  bestPercentFromPartnerRates,
  bestRatePercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatPartnerRateLabels,
} from './commission-partner.util';

describe('commission-partner.util', () => {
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

  // #5465: Get best rate answers with the partner rate cut to 2 decimals,
  // never rounded (#3106). The admin's Auto mode takes the fee off the answer
  // and saves the result as the member rate. A rounded answer can sit above
  // the partner's own rate: 4.2857% went out as 4.29, and Auto saved 3.00
  // against a 2.99 limit at a 30% fee.
  describe('bestRatePercentFromPartnerRates (#5465)', () => {
    it('cuts a partner rate with more decimals to 2, never rounding it up', () => {
      expect(bestRatePercentFromPartnerRates([{ Commission: '4.2857%' }])).toBe(
        4.28,
      );
      expect(bestRatePercentFromPartnerRates([{ Commission: '9.999%' }])).toBe(
        9.99,
      );
      expect(
        bestRatePercentFromPartnerRates([
          { 'Successful Sales (refer to offer description)': '0.49% - 1.479%' },
        ]),
      ).toBe(1.47);
    });

    it('keeps a 2-decimal rate as it is, where a float multiply would move it (4.35 stays 4.35)', () => {
      expect(bestRatePercentFromPartnerRates([{ Commission: '4.35%' }])).toBe(
        4.35,
      );
      expect(
        bestRatePercentFromPartnerRates([
          { Commission: '3.5%' },
          { Commission: '8.25%' },
        ]),
      ).toBe(8.25);
    });

    it('answers 0 when no partner percent is on file (#5125)', () => {
      expect(bestRatePercentFromPartnerRates([])).toBe(0);
      expect(bestRatePercentFromPartnerRates(['Flat 10 THB'])).toBe(0);
    });

    // The Auto rate is partner x (1 - fee), cut to 2 decimals: the admin's
    // `applyPlatformFee`, the same formula as the member-rate limit
    // (`memberCeiling`). So the Auto rate of the answer is `memberCeiling` of
    // the answer, and it must never be above `memberCeiling` of the partner's
    // own rate. The admin's parity test runs its real Auto mode on this
    // answer (autoCommissionFromPartner.parity.test.ts).
    it.each([
      [4.2857, 30],
      [4.2857, 0],
      [14.2857, 30],
      [9.999, 45],
      [2.857, 30],
      [6.666, 10],
      [0.715, 12.5],
      [5.005, 12.5],
      [4.35, 30],
      [8.25, 30],
    ])(
      'a %p%% partner rate at a %p%% fee: the Auto rate of the answer is at or below the member-rate limit',
      (partner, fee) => {
        const answer = bestRatePercentFromPartnerRates([
          { Commission: `${partner}%` },
        ]);

        expect(memberCeiling(answer, fee)).toBeLessThanOrEqual(
          memberCeiling(partner, fee),
        );
      },
    );

    it('a 4.2857% partner rate at the 30% fee: Auto gives 2.99, the limit, not 3.00', () => {
      const answer = bestRatePercentFromPartnerRates([
        { Commission: '4.2857%' },
      ]);

      expect(memberCeiling(4.2857, 30)).toBe(2.99);
      expect(memberCeiling(answer, 30)).toBe(2.99);
    });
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
  it('buildSuggestedAppDeeplink > given offer context > builds an app.gogocash.co shop URL without bestRate', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [{ Commission: '7%' }],
      commissionStore: 5,
      affiliateNetworkId: 'involve_asia',
    });
    expect(url).toContain('https://app.gogocash.co/shop/abc123');
    expect(url).not.toContain('gogocash.app');
    expect(url).not.toContain('/open/offer/');
    expect(url).not.toContain('bestRate=');
    expect(url).toContain('affNetwork=involve_asia');
    expect(url).toContain('currency=THB');
  });

  it('buildSuggestedAppDeeplink > given offers sharing a lookup_value > still builds distinct URLs', () => {
    const base = {
      lookupValue: 'cps',
      currency: 'USD',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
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
      deeplinkStoreId: 'shopee_cps_new',
    });
    expect(url).toContain('store=shopee_cps_new');
    expect(url).not.toContain('bestRate=');
  });

  it('buildSuggestedAppDeeplink > given the global sentinel > omits store=', () => {
    const url = buildSuggestedAppDeeplink({
      offerId: 'abc123',
      lookupValue: 'shopee-th',
      currency: 'THB',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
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
    });
    expect(url).not.toContain('store=');
  });
});
