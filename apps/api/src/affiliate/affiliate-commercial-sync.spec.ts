import { Logger } from '@nestjs/common';
import {
  AFFILIATE_SYNC_FORBIDDEN_FIELDS,
  buildManagedAffiliateRefreshPatch,
  buildManagedAffiliateSyncUpdate,
  fenceAffiliateSyncPatch,
  keepStoredPayoutCap,
  seedOnlyPartnerPreviewUrl,
  unavailableAffiliateSyncPatch,
  missingFromFeedUnavailableFilter,
} from './affiliate-commercial-sync';

describe('Shop now page is never a partner sync write (#3054)', () => {
  const syncedAt = new Date('2026-10-27T00:00:00.000Z');
  const partnerPayload = {
    commissions: [{ commission: '5%' }],
    offer_id: 5005,
    merchant_id: 103851,
    offer_name: 'TikTok Shop TH',
    shop_now_url: 'https://partner.example/product/1',
  };

  it('lists the Shop now page as a fenced field', () => {
    expect(AFFILIATE_SYNC_FORBIDDEN_FIELDS).toContain('shop_now_url');
  });

  // The Shop now page is admin-reviewed routing, like merchant_domains. A
  // provider refresh must never set or clear it.
  it('drops the Shop now page from a provider refresh patch', () => {
    expect(
      fenceAffiliateSyncPatch({
        commissions: [{ commission: '5%' }],
        shop_now_url: 'https://partner.example/product/1',
      }),
    ).toEqual({ commissions: [{ commission: '5%' }] });
  });

  it.each(['involve', 'accesstrade', 'optimise', 'impact'] as const)(
    'keeps the Shop now page out of a managed %s sync update',
    (source) => {
      const update = buildManagedAffiliateSyncUpdate(
        source,
        partnerPayload,
        syncedAt,
      );

      expect(update).not.toBeNull();
      expect(update?.$set).not.toHaveProperty('shop_now_url');
      expect(update?.$setOnInsert).not.toHaveProperty('shop_now_url');
    },
  );

  it('keeps the Shop now page out of a commercial refresh patch', () => {
    expect(
      buildManagedAffiliateRefreshPatch(partnerPayload, syncedAt),
    ).not.toHaveProperty('shop_now_url');
  });
});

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
        partner_last_synced_at: syncedAt,
      }),
    );
    // Availability is seeded on insert only: a resync never revives a hidden
    // programme. A new row is still born available, and is not customer-live
    // because it is also pending_review + disabled.
    expect(update?.$set).not.toHaveProperty('partner_availability');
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
        partner_availability: 'available',
      }),
    );
    // Insert-only country seed from the row's own feed value (M2: one shared
    // credential serves a mixed-market catalog, so the feed is the only
    // per-offer market signal). The $set fence below still proves a resync
    // can never rewrite an admin's later curation.
    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({
        countries: 'Thailand',
        countries_iso: ['TH'],
      }),
    );

    for (const field of AFFILIATE_SYNC_FORBIDDEN_FIELDS) {
      expect(update?.$set).not.toHaveProperty(field);
    }
    expect(update?.$setOnInsert).not.toHaveProperty('merchant_domains');
  });

  // #3112: "Partner allows cashback" has no default. A new programme is born
  // unanswered (null), and a resync never writes the admin's answer.
  it('seeds cashback_allowed as null on insert only, never on an existing row', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      {
        offer_id: 5116,
        merchant_id: 5116,
        offer_name: 'New partner programme',
        cashback_allowed: true,
      },
      syncedAt,
    );

    expect(update?.$setOnInsert).toHaveProperty('cashback_allowed', null);
    expect(update?.$set).not.toHaveProperty('cashback_allowed');
    expect(AFFILIATE_SYNC_FORBIDDEN_FIELDS).toContain('cashback_allowed');
    expect(
      fenceAffiliateSyncPatch({ cashback_allowed: true, currency: 'THB' }),
    ).toEqual({ currency: 'THB' });
  });

  // #5465 (the card's note on #4969): the GoGoCash fee mode is the admin's
  // choice, saved with the Cashback save (#5445). No partner sync or refresh
  // writes it, on a new row or a stored one.
  it('never writes the GoGoCash fee mode from a partner feed or refresh', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      {
        offer_id: 5117,
        merchant_id: 5117,
        offer_name: 'Partner programme',
        fee_mode: 'manual',
      },
      syncedAt,
    );

    expect(update?.$set).not.toHaveProperty('fee_mode');
    expect(update?.$setOnInsert).not.toHaveProperty('fee_mode');
    expect(AFFILIATE_SYNC_FORBIDDEN_FIELDS).toContain('fee_mode');
    expect(
      fenceAffiliateSyncPatch({ fee_mode: 'auto', currency: 'THB' }),
    ).toEqual({ currency: 'THB' });
  });

  it('refuses malformed provider identities instead of inventing one', () => {
    expect(
      buildManagedAffiliateSyncUpdate('involve', {
        offer_id: 0,
        merchant_id: 0,
      }),
    ).toBeNull();
  });

  it('feed countries win over the credential market on INSERT (shared-credential catalogs)', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      {
        offer_id: 77,
        merchant_id: 88,
        // A shared Involve credential returns rows from EVERY attached
        // market; the row's own countries is the only per-offer signal.
        countries: 'Malaysia, Singapore',
        currency: 'VND',
      },
      syncedAt,
      'vn ',
    );

    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({
        countries: 'Malaysia, Singapore',
        countries_iso: ['MY', 'SG'],
      }),
    );
    // The fence holds: a resync of an existing offer never writes countries.
    expect(update?.$set).not.toHaveProperty('countries');
    expect(update?.$set).not.toHaveProperty('countries_iso');
  });

  it('falls back to the credential market when the row carries no countries', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      { offer_id: 77, merchant_id: 88 },
      syncedAt,
      'vn ',
    );
    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({ countries: 'VN', countries_iso: ['VN'] }),
    );
  });

  // An unrecognised label is NOT a gap: `toIso2Server` falls through to
  // uppercase, and the read side canonicalises identically, so the row stays
  // findable. Pinned because it looks like a bug and is not.
  it('given a country label the ISO table does not know > then it still yields a self-consistent token', () => {
    const update = buildManagedAffiliateSyncUpdate('involve', {
      offer_id: 77,
      merchant_id: 88,
      countries: 'Wakanda',
    });

    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({
        countries: 'Wakanda',
        countries_iso: ['WAKANDA'],
      }),
    );
  });

  // #1891 INVARIANT — a seeded row carries both `countries` and non-empty
  // `countries_iso`, or neither. The contract phase deletes the legacy
  // `countries` regex read, so a row with `countries` and no tokens would be
  // permanently invisible; honestly untagged is detectable, tagged-but-
  // invisible is not.
  it('given a feed value that splits to no tokens > then it seeds neither field and warns', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const update = buildManagedAffiliateSyncUpdate('involve', {
      offer_id: 77,
      merchant_id: 88,
      countries: ',,,',
    });

    expect(update?.$setOnInsert).not.toHaveProperty('countries');
    expect(update?.$setOnInsert).not.toHaveProperty('countries_iso');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'affiliate_sync_country_label_unrecognised',
      }),
    );

    warn.mockRestore();
  });

  it.each([
    ['a plain feed country', { countries: 'Thailand' }, undefined],
    ['a multi-country feed', { countries: 'Thailand, Vietnam' }, undefined],
    ['an unrecognised label', { countries: 'Wakanda' }, undefined],
    ['a comma-bearing label', { countries: 'Korea, Republic of' }, undefined],
    ['an availability marker', { countries: 'International' }, undefined],
    ['no feed, ISO-2 market', {}, 'VN'],
    ['no feed, spelled-out market', {}, 'Thailand'],
    ['no feed, no market', {}, undefined],
    ['a separator-only feed', { countries: ',,,' }, undefined],
  ])(
    'invariant: %s seeds countries and non-empty countries_iso together, or neither',
    (_label, extra, market) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      const seed = buildManagedAffiliateSyncUpdate(
        'involve',
        { offer_id: 77, merchant_id: 88, ...extra },
        syncedAt,
        market as string | undefined,
      )?.$setOnInsert as Record<string, unknown>;

      const hasCountries = Object.prototype.hasOwnProperty.call(
        seed,
        'countries',
      );
      const iso = seed.countries_iso as string[] | undefined;
      const hasUsableTokens = Array.isArray(iso) && iso.length > 0;

      // The invariant, stated directly: the two travel together.
      expect(hasCountries).toBe(hasUsableTokens);

      jest.restoreAllMocks();
    },
  );

  // The market fallback uppercased without canonicalising, so a spelled-out
  // market produced countries_iso: ['THAILAND'] — a token no reader queries
  // for, leaving the row untagged while looking tagged.
  it('given a spelled-out credential market > then it canonicalises to ISO-2', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      { offer_id: 77, merchant_id: 88 },
      syncedAt,
      'Thailand',
    );

    expect(update?.$setOnInsert).toEqual(
      expect.objectContaining({ countries_iso: ['TH'] }),
    );
  });

  it('seeds no countries when neither feed nor credential knows the market', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      { offer_id: 77, merchant_id: 88 },
      syncedAt,
      '   ',
    );
    expect(update?.$setOnInsert).not.toHaveProperty('countries');
    expect(update?.$set).not.toHaveProperty('countries');
  });

  it('drops unsafe provider URLs instead of persisting them as commercial data', () => {
    const update = buildManagedAffiliateSyncUpdate('accesstrade', {
      offer_id: 77,
      merchant_id: 88,
      tracking_link: 'javascript:alert(1)',
      preview_url: 'https://safe.example/store',
    });

    // #1331 — an unsafe partner URL is dropped from the insert seed too, never
    // silently persisted.
    expect(update?.$set).not.toHaveProperty('tracking_link');
    expect(update?.$setOnInsert).not.toHaveProperty('tracking_link');

    /*
     * #1516 — this assertion INVERTED on purpose; it is not a test relaxed to go
     * green. It previously read `$set.preview_url`, which pinned the defect: a
     * resync overwrote an admin-authored preview_url with the partner's. Because
     * `reviewedMerchantAuthorities` falls back to preview_url and the mint path
     * selects it, that reverted the one field deciding where a member lands —
     * the same revert #1486 was filed for. It is now seeded exactly like
     * tracking_link: insert only.
     */
    expect(update?.$set).not.toHaveProperty('preview_url');
    expect(update?.$setOnInsert.preview_url).toBe('https://safe.example/store');
  });

  /*
   * #1516 revert fence, in the style of the tracking_link fence above. An
   * existing offer is the case that matters: the seed rides $setOnInsert, so a
   * resync of a row an operator has edited cannot touch either link field.
   */
  it('never $set-s preview_url, so a resync cannot revert an operator edit', () => {
    const update = buildManagedAffiliateSyncUpdate('involve', {
      offer_id: 77,
      merchant_id: 88,
      tracking_link: 'https://partner.example/track',
      preview_url: 'https://partner.example/preview',
      currency: 'THB',
    });

    expect(update?.$set).not.toHaveProperty('preview_url');
    expect(update?.$set).not.toHaveProperty('tracking_link');
    // Still seeded for a genuinely new campaign — the fix withdraws the revert,
    // not the ability to populate a freshly discovered offer.
    expect(update?.$setOnInsert.preview_url).toBe(
      'https://partner.example/preview',
    );
    // The commercial fields it exists to carry are untouched by all this.
    expect(update?.$set.currency).toBe('THB');
  });

  it('refresh seeds preview_url only when the stored offer has none', () => {
    expect(
      seedOnlyPartnerPreviewUrl({}, 'https://partner.example/preview'),
    ).toEqual({ preview_url: 'https://partner.example/preview' });

    // The operator's value wins. Once stored, a partner-seeded and an
    // admin-authored value are indistinguishable, so "has one" is the only safe
    // test — the same rule seedOnlyPartnerTrackingLink applies.
    expect(
      seedOnlyPartnerPreviewUrl(
        { preview_url: 'https://operator.example/authored' },
        'https://partner.example/preview',
      ),
    ).toEqual({});

    expect(seedOnlyPartnerPreviewUrl({}, 'javascript:alert(1)')).toEqual({});
    expect(seedOnlyPartnerPreviewUrl({}, undefined)).toEqual({});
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
        partner_last_synced_at: syncedAt,
        partner_last_sync_state: 'succeeded',
      }),
    );
    // A refresh of an attached integration can never revive a hidden programme.
    expect(patch).not.toHaveProperty('partner_availability');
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

  it('missingFromFeedUnavailableFilter > skips skip_auto_hide overrides', () => {
    expect(missingFromFeedUnavailableFilter([5103])).toEqual({
      source: { $in: ['involve', null] },
      offer_id: { $nin: [5103] },
      $nor: [{ provider_offer_id: { $in: [5103] } }],
      tracking_liveness_skip_auto_hide: { $ne: true },
    });
  });
});

describe('keepStoredPayoutCap (#3112 S3)', () => {
  it('moves max_cap from $set to $setOnInsert and leaves everything else alone', () => {
    const update = buildManagedAffiliateSyncUpdate(
      'involve',
      {
        offer_id: 5116,
        merchant_id: 9,
        max_cap: 750,
        commissions: [{ Commission: '4%' }],
      },
      new Date('2026-10-21T22:00:00.000Z'),
    );
    if (!update) throw new Error('expected an update');

    const kept = keepStoredPayoutCap(update);

    expect(kept.$set).not.toHaveProperty('max_cap');
    expect(kept.$set).toEqual(
      expect.objectContaining({ commissions: [{ Commission: '4%' }] }),
    );
    expect(kept.$setOnInsert).toEqual({ ...update.$setOnInsert, max_cap: 750 });
    // The input is not mutated, so the monthly path is unaffected.
    expect(update.$set).toHaveProperty('max_cap', 750);
  });

  it('returns an update without max_cap unchanged', () => {
    const update = { $set: { currency: 'THB' }, $setOnInsert: { offer_id: 1 } };
    expect(keepStoredPayoutCap(update)).toBe(update);
  });

  it('fences the saved hide reason from provider payloads (#3112 S1)', () => {
    expect(
      fenceAffiliateSyncPatch({
        partner_hidden_reason: 'partner_dropped',
        partner_hidden_at: new Date(),
        currency: 'THB',
      }),
    ).toEqual({ currency: 'THB' });
  });
});
