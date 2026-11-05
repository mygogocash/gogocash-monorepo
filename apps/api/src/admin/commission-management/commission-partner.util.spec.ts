import { classifyMemberRates, memberCeiling } from 'src/offer/member-rate-rule';

import {
  bestRatePercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatPartnerRateLabels,
} from './commission-partner.util';

/** Every x/7 rate from 0.01% to 25%: x in hundredths, from 0.07 to 175. */
const X7_RATES: readonly number[] = Array.from(
  { length: 17500 - 7 + 1 },
  (_, index) => (index + 7) / 700,
);

/** A rate as a partner writes it: to 4 decimals (1.4286%), and in full. */
const writings = (rate: number): string[] => [rate.toFixed(4), String(rate)];

describe('commission-partner.util', () => {
  it('bestRatePercentFromPartnerRates > given Involve-style commission rows > returns the highest percent', () => {
    const commissions = [
      { Commission: '3.5%' },
      { Commission: '8.25%' },
      { 'New users': '5%' },
    ];
    expect(bestRatePercentFromPartnerRates(commissions)).toBe(8.25);
  });

  it('bestRatePercentFromPartnerRates > given a range string > returns the upper bound percent', () => {
    expect(
      bestRatePercentFromPartnerRates([
        { 'Successful Sales (refer to offer description)': '0.49% - 1.47%' },
      ]),
    ).toBe(1.47);
  });

  // #5491: Get best rate reads a partner's rows with the member-rate limit's
  // own reading (`partnerPercent`, offer/member-rate-rule.ts) and answers with
  // the rate exactly as read. The admin's Auto mode takes the fee off the
  // answer once and cuts the result (`applyPlatformFee`, the same formula as
  // `memberCeiling`), so Auto lands on the limit itself. It used to take the
  // largest N% found anywhere in a value: rows [4.2857%, "Up to 12%"]
  // answered 12 while the limit read 4.2857, and Auto suggested 8.40 against
  // a 2.99 limit at a 30% fee. And since #5482 it cut the answer, so Auto cut
  // twice and could land 0.01 under the limit (1.4286% at 30%: 0.99 against
  // 1.00).
  describe('bestRatePercentFromPartnerRates (#5491)', () => {
    it('rows [4.2857%, "Up to 12%"]: answers 4.2857, the rate the limit reads, so Auto at a 30% fee is 2.99, the limit', () => {
      const commissions = [
        { Commission: '4.2857%' },
        { 'New users': 'Up to 12%' },
      ];

      const answer = bestRatePercentFromPartnerRates(commissions);

      expect(answer).toBe(4.2857);
      expect(memberCeiling(answer, 30)).toBe(2.99);
      expect(classifyMemberRates({ commissions }, 30).percent_ceiling).toBe(
        2.99,
      );
    });

    it('several partner percents and an amount: the answer is the percent the limit is taken from', () => {
      const commissions = [
        { Commission: '3.5%' },
        { Commission: '8.25%' },
        { Single: 'USD 9.10' },
      ];

      const answer = bestRatePercentFromPartnerRates(commissions);

      expect(answer).toBe(8.25);
      for (const fee of [0, 30, 50]) {
        expect([fee, memberCeiling(answer, fee)]).toEqual([
          fee,
          classifyMemberRates({ commissions }, fee).percent_ceiling,
        ]);
      }
    });

    it('answers the partner rate exactly as written, never cut and never rounded', () => {
      expect(bestRatePercentFromPartnerRates([{ Commission: '4.2857%' }])).toBe(
        4.2857,
      );
      expect(bestRatePercentFromPartnerRates([{ Commission: '9.999%' }])).toBe(
        9.999,
      );
      expect(
        bestRatePercentFromPartnerRates([
          { 'Successful Sales (refer to offer description)': '0.49% - 1.479%' },
        ]),
      ).toBe(1.479);
      expect(bestRatePercentFromPartnerRates([{ Commission: '4.35%' }])).toBe(
        4.35,
      );
    });

    it('1.4286% at a 30% fee: the Auto rate of the answer is 1.00, the limit, not 0.99', () => {
      const answer = bestRatePercentFromPartnerRates([
        { Commission: '1.4286%' },
      ]);

      expect(memberCeiling(1.4286, 30)).toBe(1);
      expect(memberCeiling(answer, 30)).toBe(1);
    });

    it('reads a partner row as the limit does: a bare number is a percent, and an amount or words around a number are not', () => {
      expect(bestRatePercentFromPartnerRates([{ Commission: '7.25' }])).toBe(
        7.25,
      );
      expect(bestRatePercentFromPartnerRates([{ Commission: '3-5%' }])).toBe(5);
      expect(
        bestRatePercentFromPartnerRates([
          { Commission: '2%' },
          { 'New users': '12% for new users' },
          { Single: 'THB 50' },
        ]),
      ).toBe(2);
    });

    // #5491 review (H1): AccessTrade writes a fixed reward as a plain number,
    // and rows synced before the mapper wrote it as an amount hold it bare
    // (`{ CPC: '100' }`, a THB amount per click). It is not a percent: the
    // answer is 5, so Auto at a 30% fee is 3.50, the limit, never 70.
    it('an AccessTrade row: a value without % is not a percent, so the answer is 5 and Auto at 30% is 3.50, the limit', () => {
      const commissions = [{ CPA_SALES: '5%' }, { CPC: '100' }];

      const answer = bestRatePercentFromPartnerRates(
        commissions,
        'accesstrade',
      );

      expect(answer).toBe(5);
      expect(memberCeiling(answer, 30)).toBe(3.5);
      expect(
        classifyMemberRates({ source: 'accesstrade', commissions }, 30)
          .percent_ceiling,
      ).toBe(3.5);
      expect(
        bestRatePercentFromPartnerRates([{ CPC: '100' }], 'accesstrade'),
      ).toBe(0);
    });

    // #5491 review round 2 (M1): Impact writes a percent with its sign, and
    // its bulk import stored a flat amount with no currency bare before #5176
    // (`{ Commission: '5' }`). That amount is not a percent: the answer is 0,
    // as it was before #5491, so Auto suggests no member rate from it, and
    // the limit has no percent to compare with either.
    it('an Impact row: a flat amount stored bare is not a percent, so the answer is 0 and the limit has no percent', () => {
      const commissions = [{ Commission: '5' }];

      expect(bestRatePercentFromPartnerRates(commissions, 'impact')).toBe(0);
      expect(
        classifyMemberRates({ source: 'impact', commissions }, 30)
          .percent_ceiling,
      ).toBeNull();
      expect(
        bestRatePercentFromPartnerRates([{ Commission: '4.25%' }], 'impact'),
      ).toBe(4.25);
    });

    it('answers 0 when no partner percent is on file (#5125)', () => {
      expect(bestRatePercentFromPartnerRates([])).toBe(0);
      expect(bestRatePercentFromPartnerRates(['Flat 10 THB'])).toBe(0);
      expect(
        bestRatePercentFromPartnerRates([{ Commission: 'Up to 12%' }]),
      ).toBe(0);
      expect(bestRatePercentFromPartnerRates([{ Single: 'USD 9.10' }])).toBe(0);
    });

    // The Auto rate is the answer x (1 - fee), cut to 2 decimals: the admin's
    // `applyPlatformFee`, the same formula as `memberCeiling`. The admin's
    // parity test runs its real Auto mode on this answer
    // (autoCommissionFromPartner.parity.test.ts).
    it.each([0, 30, 50])(
      'every x/7 rate from 0.01%% to 25%% at a %p%% fee: the Auto rate of the answer is the limit exactly',
      (fee) => {
        const misses: string[] = [];
        for (const rate of X7_RATES) {
          for (const text of writings(rate)) {
            const commissions = [{ Commission: `${text}%` }];
            const auto = memberCeiling(
              bestRatePercentFromPartnerRates(commissions),
              fee,
            );
            const limit = classifyMemberRates(
              { commissions },
              fee,
            ).percent_ceiling;
            if (auto !== limit || auto !== memberCeiling(Number(text), fee)) {
              misses.push(`${text}%: Auto ${auto}, limit ${limit}`);
            }
          }
        }

        expect({ misses: misses.length, first: misses.slice(0, 5) }).toEqual({
          misses: 0,
          first: [],
        });
      },
    );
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
