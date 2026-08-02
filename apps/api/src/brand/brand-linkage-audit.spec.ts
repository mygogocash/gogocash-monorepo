import { auditBrandLinkage, legacyLookupSlug } from './brand-linkage-audit';

describe('Brand linkage audit', () => {
  const brands = [{ id: 'brand-acme', slug: 'acme', name: 'Acme' }];

  it('auto-links a single-network legacy lookup key to one canonical Brand', () => {
    expect(
      auditBrandLinkage(
        [
          {
            id: 'offer-th',
            source: 'optimise',
            lookupValue: 'acme_th',
            partnerDisplayName: 'Acme Thailand',
          },
        ],
        brands,
      ),
    ).toEqual({
      alreadyLinked: 0,
      autoLink: [
        {
          offerId: 'offer-th',
          brandId: 'brand-acme',
          slug: 'acme',
          source: 'optimise',
        },
      ],
      review: [],
    });
  });

  it('quarantines cross-network rows instead of merging them by partner name', () => {
    const audit = auditBrandLinkage(
      [
        {
          id: 'optimise-acme',
          source: 'optimise',
          lookupValue: 'acme_th',
          partnerDisplayName: 'Acme',
        },
        {
          id: 'involve-acme',
          source: 'involve',
          lookupValue: 'acme_sg',
          partnerDisplayName: 'Acme',
        },
      ],
      brands,
    );

    expect(audit.autoLink).toEqual([]);
    expect(audit.review).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          offerId: 'optimise-acme',
          reason: 'cross_network_collision',
        }),
        expect.objectContaining({
          offerId: 'involve-acme',
          reason: 'cross_network_collision',
        }),
      ]),
    );
  });

  it('requires review when a canonical Brand has not already been created', () => {
    const audit = auditBrandLinkage(
      [
        {
          id: 'offer-new',
          source: 'accesstrade',
          lookupValue: 'new_shop_th',
          partnerDisplayName: 'New Shop',
        },
      ],
      brands,
    );

    expect(audit.autoLink).toEqual([]);
    expect(audit.review[0]).toMatchObject({
      reason: 'missing_canonical_brand',
      slug: 'new_shop',
    });
  });

  it('does not derive a migration identity from a partner display name', () => {
    expect(legacyLookupSlug('')).toBeNull();
    expect(legacyLookupSlug('Acme brand')).toBeNull();
    expect(legacyLookupSlug('acme_th')).toBe('acme');
  });
});
