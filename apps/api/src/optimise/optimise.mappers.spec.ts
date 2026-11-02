import {
  appendOptimiseUid,
  mapOptimiseCampaignStatus,
  mapOptimiseCampaignToOffer,
  mapOptimiseConversionToConversionPayload,
  normalizeOptimiseStatus,
} from './optimise.mappers';

describe('mapOptimiseCampaignStatus', () => {
  // Dead campaigns are rejected outright; everything else — including `live` —
  // lands in the admin Pending tab. Per offer.schema.ts, Optimise sync writes
  // pending_review on newly-seen offers: being live upstream means the campaign
  // is *available*, not that GoGoCash has agreed to surface it to customers.
  it('maps live to pending_review, not straight to approved', () => {
    expect(mapOptimiseCampaignStatus('live')).toBe('pending_review');
  });

  it('maps closed and rejected to rejected', () => {
    expect(mapOptimiseCampaignStatus('closed')).toBe('rejected');
    expect(mapOptimiseCampaignStatus('rejected')).toBe('rejected');
  });

  it('maps waiting/pending/unknown to pending_review', () => {
    expect(mapOptimiseCampaignStatus('waiting')).toBe('pending_review');
    expect(mapOptimiseCampaignStatus('pending')).toBe('pending_review');
    expect(mapOptimiseCampaignStatus(undefined)).toBe('pending_review');
    expect(mapOptimiseCampaignStatus('anything-else')).toBe('pending_review');
  });
});

describe('appendOptimiseUid', () => {
  it('appends uid as the first query param when the url has none', () => {
    expect(
      appendOptimiseUid('https://track.optimise.example/c/1001', 'user-123'),
    ).toBe('https://track.optimise.example/c/1001?uid=user-123');
  });

  it('appends uid with & when the url already has a query string', () => {
    expect(
      appendOptimiseUid('https://track.optimise.example/c/1001?a=1', 'u2'),
    ).toBe('https://track.optimise.example/c/1001?a=1&uid=u2');
  });

  it('url-encodes the user id', () => {
    expect(appendOptimiseUid('https://x.example/', 'a b/c')).toBe(
      'https://x.example/?uid=a%20b%2Fc',
    );
  });

  it('returns an empty string unchanged (nothing to append to)', () => {
    expect(appendOptimiseUid('', 'user-123')).toBe('');
  });
});

describe('mapOptimiseCampaignToOffer', () => {
  const campaign = {
    productId: 1001,
    campaignId: 5001,
    name: 'Acme Store',
    description: 'Acme description',
    status: 'live',
    currencyCode: 'THB',
    payout: { currency: 'THB', type: 'CPS 5%' },
    commission: { value: '5', type: 'percentage' },
    advertiserId: '778',
    advertiserName: 'Acme',
    baseTrackingUrl: 'https://track.optimise.example/c/1001',
    landingPage: { websiteUrl: 'https://acme.example' },
    markets: [
      { id: 764, name: 'Thailand', primary: true },
      { id: 702, name: 'Singapore', primary: false },
    ],
    campaignLogo: { guid: 'g', location: 'https://cdn.example/acme.png' },
    cookieDuration: 30,
    validationWindow: 60,
    deepLinkEnabled: true,
  };

  it('maps every core field from an Optimise publisher campaign', () => {
    expect(mapOptimiseCampaignToOffer(campaign)).toEqual({
      offer_id: 1001,
      merchant_id: 778,
      offer_name: 'Acme Store',
      description: 'Acme description',
      currency: 'THB',
      preview_url: 'https://acme.example',
      tracking_link: 'https://track.optimise.example/c/1001',
      countries: 'Thailand, Singapore',
      commissions: [{ payout: 'CPS 5%' }, { commission: '5' }],
      commission_tracking: 'percentage',
      status: 'pending_review',
      tracking_days: 30,
      validation_terms: 60,
    });
  });

  it('#3890 > passes through the Get Campaign cashback flag for Find', () => {
    expect(
      mapOptimiseCampaignToOffer({ ...campaign, cashback: true }),
    ).toMatchObject({ cashback: true });
    expect(
      mapOptimiseCampaignToOffer({ ...campaign, cashback: false }),
    ).toMatchObject({ cashback: false });
    expect(mapOptimiseCampaignToOffer(campaign)).not.toHaveProperty('cashback');
  });

  it('never maps provider media or structured media assets into GoGoCash-owned fields', () => {
    const result = mapOptimiseCampaignToOffer({
      ...campaign,
      logo: 'https://cdn.example/provider-logo.png',
      logo_desktop: 'https://cdn.example/provider-logo-desktop.png',
      logo_mobile: 'https://cdn.example/provider-logo-mobile.png',
      logo_circle: 'https://cdn.example/provider-logo-circle.png',
      banner: 'https://cdn.example/provider-banner.png',
      banner_mobile: 'https://cdn.example/provider-banner-mobile.png',
      logo_asset: { url: 'https://cdn.example/provider-logo-asset.png' },
      banner_asset: { url: 'https://cdn.example/provider-banner-asset.png' },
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

  it('falls back merchant_id to productId when advertiserId is not numeric', () => {
    const result = mapOptimiseCampaignToOffer({
      ...campaign,
      advertiserId: 'not-a-number',
    });
    expect(result.merchant_id).toBe(1001);
  });

  it('omits optional fields that are absent rather than writing blanks', () => {
    const result = mapOptimiseCampaignToOffer({
      productId: 42,
      name: 'Bare',
      status: 'waiting',
    });
    // Required fields always present:
    expect(result.offer_id).toBe(42);
    expect(result.merchant_id).toBe(42);
    expect(result.offer_name).toBe('Bare');
    expect(result.status).toBe('pending_review');
    // Absent optionals are not keys on the patch (no undefined/'' overwrites):
    expect(result).not.toHaveProperty('preview_url');
    expect(result).not.toHaveProperty('logo');
    expect(result).not.toHaveProperty('tracking_link');
    expect(result).not.toHaveProperty('commissions');
  });
});

describe('mapOptimiseConversionToConversionPayload', () => {
  it('normalizes status correctly', () => {
    expect(normalizeOptimiseStatus('approved')).toBe('approved');
    expect(normalizeOptimiseStatus('paid')).toBe('approved');
    expect(normalizeOptimiseStatus('rejected')).toBe('rejected');
    expect(normalizeOptimiseStatus('pending')).toBe('pending');
  });

  it('maps a raw Optimise conversion into internal Conversion payload', () => {
    const raw = {
      conversionId: 'OPT12345',
      productId: 1001,
      campaignName: 'Shopee Promo',
      advertiserId: 50,
      status: 'validated',
      conversionDate: '2026-07-20T10:00:00Z',
      currency: 'THB',
      orderValue: 500,
      commission: 25,
      uniqueIds: { uid: '66a1b2c3d4e5f67890123456' },
    };

    const payload = mapOptimiseConversionToConversionPayload(raw);
    expect(payload).not.toBeNull();
    expect(payload?.provider_conversion_id).toBe('OPT12345');
    expect(payload?.source).toBe('optimise');
    expect(payload?.offer_id).toBe(1001);
    expect(payload?.offer_name).toBe('Shopee Promo');
    expect(payload?.aff_sub1).toBe('user_id:66a1b2c3d4e5f67890123456');
    expect(payload?.conversion_status).toBe('approved');
    expect(payload?.sale_amount).toBe(500);
    expect(payload?.payout).toBe(25);
  });

  it('strips postback credential fields from Conversion.raw', () => {
    const payload = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT-SECRET',
      productId: 1,
      status: 'approved',
      token: 'live-postback-secret',
      commission: 1,
    });
    expect(payload).not.toBeNull();
    const raw = payload?.raw as Record<string, unknown>;
    expect(raw).not.toHaveProperty('token');
    expect(raw.source).toBe('optimise_pull');
    expect(raw.conversionId).toBe('OPT-SECRET');
  });

  it('given an order > then conversion_id is its #3110 52-bit id, not the old 31-bit hash', () => {
    const payload = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT12345',
      productId: 1001,
    });
    expect(payload?.conversion_id).toBe(8987341635016171);
  });

  it('given two orders the old hash could not tell apart > then their conversion_ids differ', () => {
    const first = mapOptimiseConversionToConversionPayload({
      conversionId: 'Aa',
      productId: 1,
    });
    const second = mapOptimiseConversionToConversionPayload({
      conversionId: 'BB',
      productId: 1,
    });
    expect(first?.conversion_id).not.toBe(second?.conversion_id);
  });

  it('returns null if conversionId is missing', () => {
    expect(mapOptimiseConversionToConversionPayload({})).toBeNull();
  });

  it("keeps Optimise's reason for a rejected order as its note, and the code on raw (#3131 S1)", () => {
    const payload = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT-R1',
      productId: 1001,
      status: 'rejected',
      rejectionCode: 320,
      rejectionReason: '  Order cancelled  ',
    });
    expect(payload?.conversion_status).toBe('rejected');
    expect(payload?.affiliate_remarks).toBe('Order cancelled');
    expect((payload?.raw as Record<string, unknown>)?.rejectionCode).toBe(320);
  });

  it('PIN: sends an empty note for an open or approved order, and for a rejected order with a blank reason', () => {
    for (const status of ['pending', 'approved', 'validated']) {
      expect(
        mapOptimiseConversionToConversionPayload({
          conversionId: 'OPT-R2',
          productId: 1,
          status,
          rejectionReason: 'Order cancelled',
        })?.affiliate_remarks,
      ).toBe('');
    }
    expect(
      mapOptimiseConversionToConversionPayload({
        conversionId: 'OPT-R3',
        productId: 1,
        status: 'rejected',
        rejectionReason: '   ',
      })?.affiliate_remarks,
    ).toBe('');
  });

  it('clears the rejection note when the same order is later validated (#3131 S1)', () => {
    const rejected = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT-R4',
      productId: 1001,
      status: 'rejected',
      rejectionReason: 'Bot traffic detected',
    });
    expect(rejected?.affiliate_remarks).toBe('Bot traffic detected');

    const validated = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT-R4',
      productId: 1001,
      status: 'validated',
    });
    expect(validated?.conversion_status).toBe('approved');
    expect(validated?.affiliate_remarks).toBe('');
  });
});
