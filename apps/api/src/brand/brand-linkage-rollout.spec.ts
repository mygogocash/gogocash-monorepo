import {
  applyBrandLinkageRollout,
  attachCanonicalTopBrandIds,
  legacyRouteCountries,
  parseReviewedBrandLinkageMapping,
  planBrandLinkageRollout,
  type BrandLinkageRolloutPort,
  type RolloutLinkageOffer,
  type TopBrandConfigSnapshot,
} from './brand-linkage-rollout';

const brands = [
  { id: 'brand-acme', slug: 'acme', name: 'Acme' },
  { id: 'brand-reviewed', slug: 'gogo-reviewed', name: 'Reviewed Brand' },
];

function offer(
  id: string,
  patch: Partial<RolloutLinkageOffer> = {},
): RolloutLinkageOffer {
  return {
    id,
    source: 'optimise',
    lookupValue: 'acme_th',
    partnerDisplayName: 'Acme Partner Listing',
    offerId: 42,
    merchantId: 42,
    countries: 'Thailand',
    disabled: false,
    status: 'approved',
    partnerAvailability: 'available',
    ...patch,
  };
}

describe('Brand linkage rollout', () => {
  it('requires a reviewed mapping for every quarantined audit row while auto-linking only unambiguous legacy slugs', () => {
    const auto = offer('offer-auto');
    const ambiguous = offer('offer-review', {
      lookupValue: 'unknown_th',
      partnerDisplayName: 'Partner-only name',
    });
    const mapping = parseReviewedBrandLinkageMapping({
      version: 1,
      mappings: [{ offerId: 'offer-review', brandId: 'brand-reviewed' }],
    });

    const plan = planBrandLinkageRollout([auto, ambiguous], brands, mapping);

    expect(plan.assignments).toEqual([
      { offerId: 'offer-auto', brandId: 'brand-acme', origin: 'auto' },
      {
        offerId: 'offer-review',
        brandId: 'brand-reviewed',
        origin: 'reviewed',
      },
    ]);
    expect(plan.brandByOffer.get('offer-auto')).toBe('brand-acme');
    expect(plan.brandByOffer.get('offer-review')).toBe('brand-reviewed');
  });

  it('fails closed when an audit review row has no explicit Brand mapping', () => {
    expect(() =>
      planBrandLinkageRollout(
        [
          offer('offer-review', {
            lookupValue: 'unknown_th',
            partnerDisplayName: 'Partner-only name',
          }),
        ],
        brands,
        { version: 1, mappings: [] },
      ),
    ).toThrow(/review mapping is required/i);
  });

  it('does not let a reviewed mapping override an unambiguous canonical proposal', () => {
    expect(() =>
      planBrandLinkageRollout([offer('offer-auto')], brands, {
        version: 1,
        mappings: [{ offerId: 'offer-auto', brandId: 'brand-reviewed' }],
      }),
    ).toThrow(/conflicts with its unambiguous audit proposal/i);
  });

  it('preserves each saved Top Brand order while adding canonical Brand IDs', () => {
    const config: TopBrandConfigSnapshot = {
      id: 'config-1',
      brands: [
        { offerId: 'offer-a', cashback: '1%' },
        { offerId: 'offer-b', cashback: '2%' },
      ],
      brandsDesktop: [{ offerId: 'offer-b', cashback: '2%' }],
      brandsMobile: [{ offerId: 'offer-a', cashback: '1%' }],
    };
    const enriched = attachCanonicalTopBrandIds(
      config,
      new Map([
        ['offer-a', 'brand-a'],
        ['offer-b', 'brand-b'],
      ]),
    );

    expect(enriched.changed).toBe(true);
    expect(enriched.entriesEnriched).toBe(4);
    expect(enriched.config.brands?.map((entry) => entry.offerId)).toEqual([
      'offer-a',
      'offer-b',
    ]);
    expect(enriched.config.brands?.map((entry) => entry.brandId)).toEqual([
      'brand-a',
      'brand-b',
    ]);
    expect(enriched.config.brandsDesktop?.[0]).toMatchObject({
      offerId: 'offer-b',
      brandId: 'brand-b',
      cashback: '2%',
    });
  });

  it('creates initial route coverage transactionally and is idempotent on retry', async () => {
    const plan = planBrandLinkageRollout(
      [
        offer('offer-auto', {
          countries: 'Thailand, Korea, Republic of',
        }),
      ],
      brands,
      { version: 1, mappings: [] },
    );
    const links = new Map<string, string>();
    const routes = new Set<string>();
    const events: string[] = [];
    let config: TopBrandConfigSnapshot = {
      id: 'config-1',
      brands: [{ offerId: 'offer-auto', cashback: '5%' }],
    };
    const port: BrandLinkageRolloutPort<object> = {
      withTransaction: async (work) => work({}),
      ensureActiveBrand: async (brandId) => {
        events.push(`brand:${brandId}`);
      },
      linkOffer: async (offerId, brandId) => {
        const current = links.get(offerId);
        if (current && current !== brandId) {
          throw new Error('linked to another Brand');
        }
        if (current) return 'already-linked';
        links.set(offerId, brandId);
        events.push(`link:${offerId}`);
        return 'linked';
      },
      listActiveBrandIntegrations: async () => [
        {
          offerId: 'offer-auto',
          countries: 'Thailand, Korea, Republic of',
        },
      ],
      upsertInitialRoute: async (brandId, integrationId, country) => {
        routes.add(`${brandId}:${integrationId}:${country}`);
      },
      setRoutePriorityMode: async (brandId) => {
        events.push(`route-mode:${brandId}`);
      },
      loadTopBrandConfig: async () => config,
      saveTopBrandConfig: async (next) => {
        config = next;
      },
    };

    const first = await applyBrandLinkageRollout(port, plan);
    const second = await applyBrandLinkageRollout(port, plan);

    expect(first).toMatchObject({
      offersLinked: 1,
      offersAlreadyLinked: 0,
      initialRoutesEnsured: 2,
      brandsMovedToRoutePriority: 1,
      topBrandEntriesEnriched: 1,
    });
    expect(second).toMatchObject({
      offersLinked: 0,
      offersAlreadyLinked: 1,
      initialRoutesEnsured: 2,
      topBrandEntriesEnriched: 0,
    });
    expect(routes).toEqual(
      new Set([
        'brand-acme:offer-auto:Thailand',
        'brand-acme:offer-auto:Korea, Republic of',
      ]),
    );
    expect(config.brands?.[0]).toMatchObject({
      offerId: 'offer-auto',
      brandId: 'brand-acme',
    });
    expect(events).toEqual(
      expect.arrayContaining([
        'brand:brand-acme',
        'link:offer-auto',
        'route-mode:brand-acme',
      ]),
    );
  });

  it('keeps Korea, Republic of as one route label', () => {
    expect(legacyRouteCountries('Thailand, Korea, Republic of')).toEqual([
      'Thailand',
      'Korea, Republic of',
    ]);
  });
});
