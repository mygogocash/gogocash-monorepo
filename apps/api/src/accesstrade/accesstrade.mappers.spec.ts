import { bestRatePercentFromPartnerRates } from 'src/admin/commission-management/commission-partner.util';
import {
  memberRateRefusalMessage,
  memberRateRefusals,
} from 'src/offer/member-rate-refusal';
import { classifyMemberRates, memberCeiling } from 'src/offer/member-rate-rule';

import {
  mapAccesstradeCampaignStatus,
  mapAccesstradeCampaignToOffer,
  mapAccesstradeConversionToConversionPayload,
  normalizeAccesstradeStatus,
} from './accesstrade.mappers';

describe('mapAccesstradeCampaignStatus', () => {
  // Synced Accesstrade campaigns are UNAFFILIATED — they cannot earn until an
  // admin affiliates them, so none go straight to 'approved'. Running campaigns
  // wait in the Pending tab; paused/terminated are dead.
  it('maps RUNNING to pending_review (affiliation still required)', () => {
    expect(mapAccesstradeCampaignStatus('RUNNING')).toBe('pending_review');
  });

  it('maps paused/terminated/wont_run to rejected', () => {
    expect(mapAccesstradeCampaignStatus('PAUSED')).toBe('rejected');
    expect(mapAccesstradeCampaignStatus('TERMINATED')).toBe('rejected');
    expect(mapAccesstradeCampaignStatus('WONT_RUN')).toBe('rejected');
  });

  it('defaults unknown/absent to pending_review', () => {
    expect(mapAccesstradeCampaignStatus(undefined)).toBe('pending_review');
    expect(mapAccesstradeCampaignStatus('NEW')).toBe('pending_review');
  });
});

describe('mapAccesstradeCampaignToOffer', () => {
  const item = {
    id: 42,
    name: 'Shopee TH',
    imageUrl: 'https://cdn.at/shopee.png',
    url: 'https://at.example/run_tracking.php?mcn={campaign}',
    status: 'RUNNING',
    categories: [
      { id: 1, name: 'Marketplace' },
      { id: 2, name: 'Electronics' },
    ],
    defaultRewards: [
      { type: 'CPA_SALES', reward: '5%' },
      { type: 'CPC', reward: '2 THB' },
    ],
    currency: 'THB',
  };

  it('maps an unaffiliated Accesstrade campaign item', () => {
    expect(mapAccesstradeCampaignToOffer(item)).toEqual({
      offer_id: 42,
      merchant_id: 42,
      offer_name: 'Shopee TH',
      tracking_link: 'https://at.example/run_tracking.php?mcn={campaign}',
      categories: 'Marketplace, Electronics',
      commissions: [{ CPA_SALES: '5%' }, { CPC: '2 THB' }],
      commission_tracking: 'CPA_SALES',
      currency: 'THB',
      status: 'pending_review',
    });
  });

  // Live gurkha affiliated/unaffiliated items carry highestRewardSummaries,
  // not defaultRewards. Without this arm, Plan B rows land with no rates.
  const liveItem = {
    id: 1115,
    name: 'DMM Point Shop',
    url: 'https://atth.me/x',
    currency: 'THB',
    highestRewardSummaries: [
      { type: 'CPA_SALES', reward: '5%' },
      { type: 'CPC', reward: 100 },
    ],
  };

  it('maps highestRewardSummaries when defaultRewards is absent', () => {
    expect(mapAccesstradeCampaignToOffer(liveItem)).toMatchObject({
      offer_id: 1115,
      tracking_link: 'https://atth.me/x',
      commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
      commission_tracking: 'CPA_SALES',
      currency: 'THB',
    });
  });

  // #5491 review (H1): AccessTrade sends a percent reward with its sign and a
  // fixed reward as a plain number. Read as a percent, the fixed reward put
  // Get best rate at 100 and Auto at 70% at a 30% fee where the partner pays
  // 5%, and the member-rate limit agreed. The reading takes no value without
  // % on an AccessTrade row as a percent (member-rate-rule.ts).
  //
  // #5491 review round 2 (L3): the mapper keeps the reward as AccessTrade
  // sends it. Written as an amount (`THB 100`), a per-click reward became a
  // THB limit: a member cash plan passed against it, and a Cashback above
  // the percent limit read as "the partner pays fixed amounts". #5195 had
  // already ruled out reading AccessTrade per-click payouts as sale amounts.
  // #5541 changes this for CPA_FIXED on a THB campaign only (tests below).
  it('keeps a number reward as AccessTrade sent it: Get best rate answers 5, and the limit is 3.50 at a 30% fee with no amount from a per-click reward', () => {
    const offer = mapAccesstradeCampaignToOffer(liveItem);
    const commissions = offer.commissions as Record<string, string>[];

    expect(commissions).toEqual([{ CPA_SALES: '5%' }, { CPC: '100' }]);
    expect(bestRatePercentFromPartnerRates(commissions, 'accesstrade')).toBe(5);
    expect(memberCeiling(5, 30)).toBe(3.5);
    const limit = classifyMemberRates({ ...offer, source: 'accesstrade' }, 30);
    expect(limit.percent_ceiling).toBe(3.5);
    expect(limit.amount_ceilings).toEqual({});
  });

  it('a Cashback above the limit on that programme is over the percent limit, and the refusal names the percent limit only, never fixed amounts (#5491 review round 2)', () => {
    const offer = mapAccesstradeCampaignToOffer(liveItem);
    const after = { ...offer, source: 'accesstrade', commission_store: 4 };

    expect(classifyMemberRates(after, 30).status).toBe('over_ceiling');
    const refused = memberRateRefusals(
      { source: 'accesstrade', commission_store: 3 },
      after,
      30,
    );
    expect(refused.fixed_amounts).toBe(false);
    expect(memberRateRefusalMessage(refused)).toBe(
      'Cashback 4% is above what the partner pays after our 30% fee. Set it to at most 3.5%.',
    );
  });

  it('a member cash plan on that programme is checked by hand, never passed against a per-click reward (#5491 review round 2)', () => {
    const offer = mapAccesstradeCampaignToOffer(liveItem);
    const result = classifyMemberRates(
      {
        ...offer,
        source: 'accesstrade',
        product_type: [
          { name: 'Plan A', pay_in: 'cash', amount: 60, currency: 'THB' },
        ],
      },
      30,
    );

    expect(result.status).toBe('not_checkable');
    expect(result.findings).toEqual([
      {
        field: 'product_type:Plan A',
        member: 'THB 60.00',
        ceiling: null,
        fix: 'The partner pays no THB amount: check the partner terms by hand.',
      },
    ]);
  });

  it('keeps every reward as AccessTrade wrote it, with or without a currency on the item (#5491 review round 2)', () => {
    expect(
      mapAccesstradeCampaignToOffer({
        id: 7,
        currency: 'thb',
        highestRewardSummaries: [
          { type: 'CPL', reward: '25.5' },
          { type: 'CPC', reward: '2 THB' },
          { type: 'CPA_SALES', reward: '3% - 5%' },
        ],
      }).commissions,
    ).toEqual([{ CPL: '25.5' }, { CPC: '2 THB' }, { CPA_SALES: '3% - 5%' }]);
    const offer = mapAccesstradeCampaignToOffer({
      id: 8,
      highestRewardSummaries: [{ type: 'CPC', reward: 100 }],
    });
    expect(offer.commissions).toEqual([{ CPC: '100' }]);
    expect(
      bestRatePercentFromPartnerRates(
        offer.commissions as Record<string, string>[],
        'accesstrade',
      ),
    ).toBe(0);
  });

  it('never maps provider media or structured media assets into GoGoCash-owned fields', () => {
    const result = mapAccesstradeCampaignToOffer({
      ...item,
      logo: 'https://cdn.at/provider-logo.png',
      logo_desktop: 'https://cdn.at/provider-logo-desktop.png',
      logo_mobile: 'https://cdn.at/provider-logo-mobile.png',
      logo_circle: 'https://cdn.at/provider-logo-circle.png',
      banner: 'https://cdn.at/provider-banner.png',
      banner_mobile: 'https://cdn.at/provider-banner-mobile.png',
      logo_asset: { url: 'https://cdn.at/provider-logo-asset.png' },
      banner_asset: { url: 'https://cdn.at/provider-banner-asset.png' },
    });

    for (const field of [
      'logo',
      'logo_desktop',
      'logo_mobile',
      'logo_circle',
      'banner',
      'banner_mobile',
      'logo_asset',
      'banner_asset',
    ]) {
      expect(result).not.toHaveProperty(field);
    }
  });

  it('always sets the three required fields and omits absent optionals', () => {
    const result = mapAccesstradeCampaignToOffer({ id: 7, name: 'Bare' });
    expect(result.offer_id).toBe(7);
    expect(result.merchant_id).toBe(7);
    expect(result.offer_name).toBe('Bare');
    expect(result.status).toBe('pending_review');
    expect(result).not.toHaveProperty('commissions');
    expect(result).not.toHaveProperty('currency');
    expect(result).not.toHaveProperty('logo');
  });
});

/**
 * #5541 (founder, 4 Nov 2026, batch 4 item 16): a CPA_FIXED reward on a THB
 * campaign is stored as a THB amount, so the member-rate limit checks a
 * member cash plan against it. AccessTrade sends the reward with no currency
 * (`{ type: 'CPA_FIXED', reward: 50 }`); the campaign's own `currency` says
 * it is THB. Never CPC; CPA_SALES stays a percent; any other currency, or a
 * campaign with none, keeps the reward as sent.
 */
describe('mapAccesstradeCampaignToOffer > CPA_FIXED on a THB campaign (#5541)', () => {
  const fixedItem = {
    id: 2201,
    name: 'Fixed Cash TH',
    url: 'https://atth.me/f',
    currency: 'THB',
    highestRewardSummaries: [
      { type: 'CPA_SALES', reward: '5%' },
      { type: 'CPA_FIXED', reward: 50 },
      { type: 'CPC', reward: 100 },
    ],
  };

  const rewardOf = (currency: unknown, type: string, reward: unknown) => {
    const offer = mapAccesstradeCampaignToOffer({
      id: 9,
      ...(currency === undefined ? {} : { currency }),
      highestRewardSummaries: [{ type, reward }],
    });
    return (offer.commissions as Record<string, string>[])[0]?.[type];
  };

  const cashPlan = (amount: number, currency = 'THB') => ({
    name: 'Plan A',
    pay_in: 'cash',
    amount,
    currency,
  });

  it('stores the CPA_FIXED reward as a THB amount and leaves CPA_SALES and CPC exactly as sent', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);

    expect(offer.commissions).toEqual([
      { CPA_SALES: '5%' },
      { CPA_FIXED: 'THB 50.00' },
      { CPC: '100' },
    ]);
    expect(offer.commission_tracking).toBe('CPA_SALES');
    expect(offer.currency).toBe('THB');
  });

  it.each([
    ['a number', 'THB', 50, 'THB 50.00'],
    ['a number in text', 'THB', '50', 'THB 50.00'],
    ['a fraction', 'THB', 49.5, 'THB 49.50'],
    ['two decimals in text', 'THB', '120.25', 'THB 120.25'],
    ['a lower-case currency', 'thb', 50, 'THB 50.00'],
    ['a padded currency', ' THB ', '50', 'THB 50.00'],
  ])(
    'reads %s on a THB campaign as THB (%s, %p gives %s)',
    (_label, currency, reward, stored) => {
      expect(rewardOf(currency, 'CPA_FIXED', reward)).toBe(stored);
    },
  );

  it.each([
    [33.339, 'THB 33.33'],
    [12.345, 'THB 12.34'],
    [49.999, 'THB 49.99'],
    ['0.019', 'THB 0.01'],
    [1.005, 'THB 1.00'],
  ])(
    'cuts the amount to 2 decimals and never rounds: %p is %s',
    (reward, stored) => {
      expect(rewardOf('THB', 'CPA_FIXED', reward)).toBe(stored);
    },
  );

  // Review round 1 (L1): x 100 in binary lands just under the whole satang
  // for these (4.35 x 100 is 434.99999999999994), so a cut through a float
  // multiply would store a satang less. The shared cut works on the digits.
  it.each([
    [4.35, 'THB 4.35'],
    [1.13, 'THB 1.13'],
    [0.29, 'THB 0.29'],
    [0.57, 'THB 0.57'],
    [1.15, 'THB 1.15'],
    [2.01, 'THB 2.01'],
    [8.2, 'THB 8.20'],
    ['16.08', 'THB 16.08'],
    ['19.99', 'THB 19.99'],
    [74835839.85, 'THB 74835839.85'],
  ])(
    'keeps every satang a binary multiply would lose: %p is %s',
    (reward, stored) => {
      expect(rewardOf('THB', 'CPA_FIXED', reward)).toBe(stored);
    },
  );

  it.each([
    ['a USD campaign', 'USD', 'CPA_FIXED', 5, '5'],
    ['a VND campaign', 'VND', 'CPA_FIXED', '20000', '20000'],
    ['a campaign with no currency', undefined, 'CPA_FIXED', 50, '50'],
    ['a campaign with a blank currency', '  ', 'CPA_FIXED', 50, '50'],
    ['CPC on a THB campaign', 'THB', 'CPC', 100, '100'],
    ['CPC as text on a THB campaign', 'THB', 'CPC', '2', '2'],
    ['CPA_SALES with its sign', 'THB', 'CPA_SALES', '5%', '5%'],
    ['CPA_SALES with no sign', 'THB', 'CPA_SALES', '5', '5'],
    ['CPA_SALES as a range', 'THB', 'CPA_SALES', '3% - 5%', '3% - 5%'],
    ['another type with a number', 'THB', 'CPL', 25.5, '25.5'],
    ['a lower-case cpa_fixed', 'THB', 'cpa_fixed', 50, '50'],
    ['a CPA_FIXED percent', 'THB', 'CPA_FIXED', '5%', '5%'],
    ['a CPA_FIXED of 0', 'THB', 'CPA_FIXED', 0, '0'],
    ['a CPA_FIXED that cuts to 0', 'THB', 'CPA_FIXED', '0.004', '0.004'],
    ['a negative CPA_FIXED', 'THB', 'CPA_FIXED', -5, '-5'],
    ['a CPA_FIXED with words', 'THB', 'CPA_FIXED', '50 THB', '50 THB'],
    ['a CPA_FIXED already an amount', 'THB', 'CPA_FIXED', 'THB 50', 'THB 50'],
    ['a CPA_FIXED with a comma', 'THB', 'CPA_FIXED', '1,000', '1,000'],
    ['a CPA_FIXED in exponent form', 'THB', 'CPA_FIXED', 1e21, '1e+21'],
  ])(
    'keeps the reward as sent for %s',
    (_label, currency, type, reward, stored) => {
      expect(rewardOf(currency, type, reward)).toBe(stored);
    },
  );

  it('the percent limit and Get best rate still read only the CPA_SALES percent: 5, and 3.50 at a 30% fee', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);
    const commissions = offer.commissions as Record<string, string>[];

    expect(bestRatePercentFromPartnerRates(commissions, 'accesstrade')).toBe(5);
    const limit = classifyMemberRates({ ...offer, source: 'accesstrade' }, 30);
    expect(limit.percent_ceiling).toBe(3.5);
    expect(limit.amount_ceilings).toEqual({ THB: 35 });
  });

  it('a member cash plan at the limit passes: THB 50 x (1 - 30%) is THB 35.00', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);
    const result = classifyMemberRates(
      { ...offer, source: 'accesstrade', product_type: [cashPlan(35)] },
      30,
    );

    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
  });

  it('a member cash plan above the limit is flagged against the THB amount, never checked by hand', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);
    const result = classifyMemberRates(
      { ...offer, source: 'accesstrade', product_type: [cashPlan(35.01)] },
      30,
    );

    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      {
        field: 'product_type:Plan A',
        member: 'THB 35.01',
        ceiling: 'THB 35.00',
        fix: 'Enter the member amount: at most THB 35.00.',
      },
    ]);
  });

  it('the limit follows the fee and is cut once: THB 49.99 at 30% is THB 34.99, and THB 50 at 50% is THB 25.00', () => {
    const at = (reward: number, fee: number) =>
      classifyMemberRates(
        {
          ...mapAccesstradeCampaignToOffer({
            ...fixedItem,
            highestRewardSummaries: [{ type: 'CPA_FIXED', reward }],
          }),
          source: 'accesstrade',
        },
        fee,
      ).amount_ceilings;

    expect(at(49.99, 30)).toEqual({ THB: memberCeiling(49.99, 30) });
    expect(memberCeiling(49.99, 30)).toBe(34.99);
    expect(at(50, 50)).toEqual({ THB: 25 });
  });

  it('an upsize cash plan is checked against the same THB amount', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);
    const result = classifyMemberRates(
      {
        ...offer,
        source: 'accesstrade',
        upsize_product_types: [cashPlan(40)],
      },
      30,
    );

    expect(result.status).toBe('over_ceiling');
    expect(result.findings[0]).toMatchObject({
      field: 'upsize_product_type:Plan A',
      ceiling: 'THB 35.00',
    });
  });

  it('a save that raises a cash plan above the limit is refused with the THB limit', () => {
    const offer = mapAccesstradeCampaignToOffer(fixedItem);
    const before = {
      ...offer,
      source: 'accesstrade',
      product_type: [cashPlan(30)],
    };
    const after = { ...before, product_type: [cashPlan(36)] };

    const refused = memberRateRefusals(before, after, 30);
    expect(refused.refusals).toEqual([
      {
        field: 'product_type:Plan A',
        member: 'THB 36.00',
        ceiling: 'THB 35.00',
      },
    ]);
    expect(memberRateRefusalMessage(refused)).toBe(
      'Plan A THB 36.00 is above what the partner pays after our 30% fee. Set it to at most THB 35.00.',
    );
  });

  it('a USD campaign with a fixed reward keeps a USD cash plan checked by hand (THB only)', () => {
    const offer = mapAccesstradeCampaignToOffer({
      ...fixedItem,
      currency: 'USD',
      highestRewardSummaries: [{ type: 'CPA_FIXED', reward: 5 }],
    });
    const result = classifyMemberRates(
      { ...offer, source: 'accesstrade', product_type: [cashPlan(3, 'USD')] },
      30,
    );

    expect(offer.commissions).toEqual([{ CPA_FIXED: '5' }]);
    expect(result.status).toBe('not_checkable');
    expect(result.amount_ceilings).toEqual({});
  });

  it('a THB campaign that pays per click only keeps a cash plan checked by hand (never CPC)', () => {
    const offer = mapAccesstradeCampaignToOffer({
      ...fixedItem,
      highestRewardSummaries: [{ type: 'CPC', reward: 100 }],
    });
    const result = classifyMemberRates(
      { ...offer, source: 'accesstrade', product_type: [cashPlan(60)] },
      30,
    );

    expect(result.status).toBe('not_checkable');
    expect(result.amount_ceilings).toEqual({});
  });
});

describe('mapAccesstradeConversionToConversionPayload', () => {
  it('normalizes status correctly', () => {
    expect(normalizeAccesstradeStatus('approved')).toBe('approved');
    expect(normalizeAccesstradeStatus('success')).toBe('approved');
    expect(normalizeAccesstradeStatus('cancel')).toBe('rejected');
    expect(normalizeAccesstradeStatus('pending')).toBe('pending');
  });

  it('maps raw Accesstrade conversion into internal Conversion payload', () => {
    const raw = {
      conversionId: 'AT-ORD-998',
      campaignId: 42,
      campaignName: 'Lazada Mega',
      status: 'success',
      conversionTime: '2026-07-21T15:30:00Z',
      currency: 'THB',
      totalAmount: 1200,
      reward: 60,
      subIds: [{ label: 'uid', value: '66a1b2c3d4e5f67890123456' }],
    };

    const payload = mapAccesstradeConversionToConversionPayload(raw);
    expect(payload).not.toBeNull();
    expect(payload?.provider_conversion_id).toBe('AT-ORD-998');
    expect(payload?.source).toBe('accesstrade');
    expect(payload?.offer_id).toBe(42);
    expect(payload?.offer_name).toBe('Lazada Mega');
    expect(payload?.aff_sub1).toBe('user_id:66a1b2c3d4e5f67890123456');
    expect(payload?.conversion_status).toBe('approved');
    expect(payload?.sale_amount).toBe(1200);
    expect(payload?.payout).toBe(60);
  });

  it('strips postback credential fields from Conversion.raw', () => {
    const payload = mapAccesstradeConversionToConversionPayload({
      conversionId: 'AT-SECRET',
      campaignId: 1,
      status: 'success',
      token: 'live-postback-secret',
      reward: 1,
    });
    expect(payload).not.toBeNull();
    const raw = payload?.raw as Record<string, unknown>;
    expect(raw).not.toHaveProperty('token');
    expect(raw.source).toBe('accesstrade_pull');
    expect(raw.conversionId).toBe('AT-SECRET');
  });

  it('given an order > then conversion_id is its #3110 52-bit id, not the old 31-bit hash', () => {
    const payload = mapAccesstradeConversionToConversionPayload({
      conversionId: 'AT-ORD-998',
      campaignId: 42,
    });
    expect(payload?.conversion_id).toBe(5885654778311708);
  });

  it('given two orders the old hash could not tell apart > then their conversion_ids differ', () => {
    const first = mapAccesstradeConversionToConversionPayload({
      conversionId: 'Aa',
      campaignId: 1,
    });
    const second = mapAccesstradeConversionToConversionPayload({
      conversionId: 'BB',
      campaignId: 1,
    });
    expect(first?.conversion_id).not.toBe(second?.conversion_id);
  });

  it('returns null if conversionId/orderId is missing', () => {
    expect(mapAccesstradeConversionToConversionPayload({})).toBeNull();
  });
});
