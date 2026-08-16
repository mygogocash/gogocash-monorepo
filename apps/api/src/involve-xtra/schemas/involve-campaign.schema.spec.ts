import {
  INVOLVE_CAMPAIGN_COLLECTION,
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaignSchema,
} from './involve-campaign.schema';

describe('InvolveCampaignSchema', () => {
  it('uses the dedicated involve_campaigns collection with a source default', () => {
    expect(INVOLVE_CAMPAIGN_COLLECTION).toBe('involve_campaigns');
    expect(INVOLVE_CAMPAIGN_SOURCE).toBe('involve_campaigns');
    expect(InvolveCampaignSchema.path('source').options.default).toBe(
      INVOLVE_CAMPAIGN_SOURCE,
    );
  });

  it('requires dedupe + attribution fields and defaults active=true', () => {
    expect(
      InvolveCampaignSchema.path('campaignBannerId').options.required,
    ).toBe(true);
    expect(InvolveCampaignSchema.path('trackingLink').options.required).toBe(
      true,
    );
    expect(InvolveCampaignSchema.path('active').options.default).toBe(true);
    expect(InvolveCampaignSchema.path('withBanner').options.default).toBe(
      false,
    );
    expect(InvolveCampaignSchema.path('offerId').options.default).toBeNull();
    expect(
      InvolveCampaignSchema.path('categoryKey').options.default,
    ).toBeNull();
  });

  it('declares the dedupe-unique and serving indexes', () => {
    const indexes = InvolveCampaignSchema.indexes();
    expect(indexes).toContainEqual([
      { source: 1, campaignBannerId: 1 },
      expect.objectContaining({ unique: true }),
    ]);
    expect(indexes).toContainEqual([
      { active: 1, dateEnd: 1 },
      expect.anything(),
    ]);
  });

  // #1912 item 2 — campaigns are pulled per market (`filters[country]`), so a
  // VN/PH voucher lands in the same collection as the TH ones. Without a market
  // dimension the deal surface cannot tell them apart and mixes them.
  it('carries the market dimension so multi-market vouchers cannot mix', () => {
    expect(InvolveCampaignSchema.path('country')).toBeDefined();
    expect(InvolveCampaignSchema.path('country').options.required).toBe(true);
  });

  it('declares the market-scoped serving index (mirrors involve_shops)', () => {
    expect(InvolveCampaignSchema.indexes()).toContainEqual([
      { source: 1, country: 1, active: 1 },
      expect.anything(),
    ]);
  });
});
