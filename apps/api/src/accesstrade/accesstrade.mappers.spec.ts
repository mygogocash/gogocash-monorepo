import { bestRatePercentFromPartnerRates } from 'src/admin/commission-management/commission-partner.util';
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
      commissions: [{ CPA_SALES: '5%' }, { CPC: 'THB 100' }],
      commission_tracking: 'CPA_SALES',
      currency: 'THB',
    });
  });

  // #5491 review (H1): AccessTrade sends a percent reward with its sign and a
  // fixed reward as a plain number. Written bare (`'100'`), the fixed reward
  // read as 100%: Get best rate answered 100 and Auto suggested 70% at a 30%
  // fee where the partner pays 5%, and the member-rate limit agreed. Written
  // as an amount in the campaign's currency, it reads as one everywhere.
  it('writes a number reward as an amount in the campaign currency, so Get best rate answers 5 and the limit is 3.50 at a 30% fee (#5491 review)', () => {
    const offer = mapAccesstradeCampaignToOffer(liveItem);
    const commissions = offer.commissions as Record<string, string>[];

    expect(bestRatePercentFromPartnerRates(commissions)).toBe(5);
    expect(bestRatePercentFromPartnerRates(commissions, 'accesstrade')).toBe(5);
    expect(memberCeiling(5, 30)).toBe(3.5);
    const limit = classifyMemberRates({ ...offer, source: 'accesstrade' }, 30);
    expect(limit.percent_ceiling).toBe(3.5);
    expect(limit.amount_ceilings).toEqual({ THB: 70 });
  });

  it('writes a plain-number text reward as an amount too, and keeps a reward written with words as the partner wrote it (#5491 review)', () => {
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
    ).toEqual([
      { CPL: 'THB 25.5' },
      { CPC: '2 THB' },
      { CPA_SALES: '3% - 5%' },
    ]);
  });

  it('keeps a number reward bare when the item has no currency code, and the reading still never takes it as a percent (#5491 review)', () => {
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
