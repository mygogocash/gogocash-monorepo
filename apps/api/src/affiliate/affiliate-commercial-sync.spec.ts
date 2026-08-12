import {
  AFFILIATE_SYNC_FORBIDDEN_FIELDS,
  buildManagedAffiliateRefreshPatch,
  buildManagedAffiliateSyncUpdate,
  unavailableAffiliateSyncPatch,
} from './affiliate-commercial-sync';

describe('buildManagedAffiliateSyncUpdate', () => {
  const syncedAt = new Date('2026-08-02T00:00:00.000Z');

  it('persists commercial data and private discovery copy only', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'optimise',
      {
        offer_id: 77,
        merchant_id: 88,
        offer_name: 'Partner campaign name',
        description: 'Partner campaign copy',
        tracking_link: 'https://partner.example/track',
        currency: 'THB',
        commissions: [{ commission: '5%' }],
        logo: 'https://partner.example/logo.png',
        banner: 'https://partner.example/banner.png',
        categories: 'Partner category',
        countries: 'Thailand',
        disabled: false,
        status: 'approved',
      },
      syncedAt,
    );

    expect(update).not.toBeNull();
    expect(update?.$set).toEqual(
      expect.objectContaining({
        source: 'optimise',
        sync_mode: 'managed',
        currency: 'THB',
        commissions: [{ commission: '5%' }],
        partner_availability: 'available',
        partner_last_synced_at: syncedAt,
      }),
    );
    // #1331 — tracking_link is admin-owned: the feed seeds it on first
    // discovery ($setOnInsert) and never $set-s it over an existing offer.
    expect(update?.$set).not.toHaveProperty('tracking_link');
    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({
        offer_id: 77,
        merchant_id: 88,
        provider_external_id: '77',
        tracking_link: 'https://partner.example/track',
        partner_display_name: 'Partner campaign name',
        partner_description: 'Partner campaign copy',
        status: 'pending_review',
        disabled: true,
      }),
    );
    for (const field of AFFILIATE_SYNC_FORBIDDEN_FIELDS) {
      expect(update?.$set).not.toHaveProperty(field);
    }
    expect(update?.$setOnInsert).not.toHaveProperty('merchant_domains');
  });

  it('refuses malformed provider identities instead of inventing one', () => {
    expect(
      buildManagedAffiliateSyncUpdate('involve', {
        offer_id: 0,
        merchant_id: 0,
      }),
    ).toBeNull();
  });

  it('drops unsafe provider URLs instead of persisting them as commercial data', () => {
    const update = buildManagedAffiliateSyncUpdate('accesstrade', {
      offer_id: 77,
      merchant_id: 88,
      tracking_link: 'javascript:alert(1)',
      preview_url: 'https://safe.example/store',
    });

    // #1331 — an unsafe partner URL is dropped from the insert seed too, never
    // silently persisted; the safe preview_url still rides the commercial $set.
    expect(update?.$set).not.toHaveProperty('tracking_link');
    expect(update?.$setOnInsert).not.toHaveProperty('tracking_link');
    expect(update?.$set.preview_url).toBe('https://safe.example/store');
  });

  it('refreshes an attached integration through the same commercial-only boundary', () => {
    const patch = buildManagedAffiliateRefreshPatch(
      {
        tracking_link: 'https://partner.example/track',
        commissions: [{ commission: '7%' }],
        logo: 'https://partner.example/logo.png',
        banner: 'https://partner.example/banner.png',
        countries: 'Thailand',
        status: 'approved',
        disabled: false,
      },
      syncedAt,
    );

    expect(patch).toEqual(
      expect.objectContaining({
        commissions: [{ commission: '7%' }],
        partner_availability: 'available',
        partner_last_synced_at: syncedAt,
        partner_last_sync_state: 'succeeded',
      }),
    );
    // #1331 — refreshing an ATTACHED integration pulls fresh commercial terms
    // (commissions, rates) but never rewrites the admin-owned tracking URL;
    // only insert-time discovery seeds it.
    expect(patch).not.toHaveProperty('tracking_link');
    for (const field of AFFILIATE_SYNC_FORBIDDEN_FIELDS) {
      expect(patch).not.toHaveProperty(field);
    }
  });

  it('marks a missing campaign unavailable without changing curation state', () => {
    expect(unavailableAffiliateSyncPatch(syncedAt)).toEqual({
      partner_availability: 'unavailable',
      partner_last_synced_at: syncedAt,
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
    });
  });
});
