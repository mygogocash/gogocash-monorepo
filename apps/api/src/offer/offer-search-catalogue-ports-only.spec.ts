import type { OfferPublicCmsReadPort } from './offer-public-cms-read.port';
import type { OfferSearchCatalogueReadPort } from './offer-search-catalogue-read.port';
import { OfferService } from './offer.service';

/**
 * #6463: the search ranking's rule reads, the featured terms list, the market
 * dedupe's brand read and the linked-brand card read go through their ports and
 * through nothing else. The service here holds no search model and no brand
 * model, so a read that skipped its port fails on the missing model. CI runs
 * this file; the recorded routes (`offer-browse.recorded` and
 * `offer-public.recorded`) prove the same answers on a real store.
 */
type PortStub = {
  [Method in keyof OfferSearchCatalogueReadPort]: jest.Mock;
};

function searchPort(overrides: Partial<PortStub> = {}): PortStub {
  return {
    findSearchRankingRules: jest
      .fn()
      .mockResolvedValue({ blacklist: [], boosts: [], featured: [] }),
    findActiveFeaturedTerms: jest.fn().mockResolvedValue([]),
    findMarketDedupeBrands: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function serviceOver(
  searchCatalogue: PortStub,
  publicCms?: Partial<Record<keyof OfferPublicCmsReadPort, jest.Mock>>,
  candidates: Array<Record<string, unknown>> = [],
) {
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service, {
    searchCatalogue,
    publicCms,
    browseRead: {
      findMarketDedupeCandidates: jest.fn().mockResolvedValue(candidates),
    },
  });
  return service;
}

type Private = {
  findMarketDuplicateLosers(
    query: Record<string, unknown>,
    country: string,
  ): Promise<unknown>;
  rankPublicSearchResults(
    search: string,
    offers: Array<Record<string, unknown>>,
  ): Promise<Array<Record<string, unknown>>>;
  projectLinkedBrandPresentation(
    offers: Array<Record<string, unknown>>,
    options: Record<string, boolean>,
  ): Promise<Array<Record<string, unknown>>>;
};

describe('OfferService search and brand reads on the ports alone (#6463)', () => {
  it('lists the featured terms from the port, answered as { data }', async () => {
    const terms = [{ _id: 'a', term: 'shoes', sort_order: 1 }];
    const port = searchPort({
      findActiveFeaturedTerms: jest.fn().mockResolvedValue(terms),
    });

    await expect(serviceOver(port).getFeaturedSearchTerms()).resolves.toEqual({
      data: terms,
    });
    expect(port.findActiveFeaturedTerms).toHaveBeenCalledTimes(1);
  });

  it('lets a failing featured terms read reach the caller', async () => {
    const port = searchPort({
      findActiveFeaturedTerms: jest.fn().mockRejectedValue(new Error('down')),
    });

    await expect(serviceOver(port).getFeaturedSearchTerms()).rejects.toThrow(
      'down',
    );
  });

  it('reads the dedupe brands from the port, once, for the offers brand ids', async () => {
    const port = searchPort();
    const service = serviceOver(port, undefined, [
      { _id: 'o1', brand_id: '64c000000000000000000001', offer_id: 1 },
      { _id: 'o2', brand_id: '64c000000000000000000001', offer_id: 2 },
      { _id: 'o3', brand_id: '64c000000000000000000002', offer_id: 3 },
    ]) as unknown as Private;

    await service.findMarketDuplicateLosers({}, 'TH');

    expect(port.findMarketDedupeBrands.mock.calls).toEqual([
      [['64c000000000000000000001', '64c000000000000000000002']],
    ]);
  });

  it('reads no brand when no offer names one', async () => {
    const port = searchPort();
    const service = serviceOver(port, undefined, [
      { _id: 'o1', offer_id: 1 },
      { _id: 'o2', offer_id: 2 },
    ]) as unknown as Private;

    await service.findMarketDuplicateLosers({}, 'TH');

    expect(port.findMarketDedupeBrands).not.toHaveBeenCalled();
  });

  describe('the search ranking', () => {
    const offers = [
      { _id: 'a', offer_id: 1, offer_name: 'Alpha shoes' },
      { _id: 'b', offer_id: 2, offer_name: 'Beta shoes' },
    ];

    it('reads no rule for a blank search', async () => {
      const port = searchPort();
      const service = serviceOver(port) as unknown as Private;

      await expect(service.rankPublicSearchResults('  ', offers)).resolves.toBe(
        offers,
      );
      expect(port.findSearchRankingRules).not.toHaveBeenCalled();
    });

    it('reads the three rule lists once, together, for a search', async () => {
      const port = searchPort();
      const service = serviceOver(port) as unknown as Private;

      await service.rankPublicSearchResults('shoes', offers);

      expect(port.findSearchRankingRules).toHaveBeenCalledTimes(1);
    });

    it('answers nothing for a search that names a blacklisted term', async () => {
      const port = searchPort({
        findSearchRankingRules: jest.fn().mockResolvedValue({
          blacklist: [{ _id: 'x', term: 'Shoes' }],
          boosts: [],
          featured: [],
        }),
      });
      const service = serviceOver(port) as unknown as Private;

      await expect(
        service.rankPublicSearchResults('cheap shoes', offers),
      ).resolves.toEqual([]);
    });

    it('drops an offer whose name holds a blacklisted term and keeps the rest', async () => {
      const port = searchPort({
        findSearchRankingRules: jest.fn().mockResolvedValue({
          blacklist: [{ _id: 'x', term: 'beta' }],
          boosts: [],
          featured: [],
        }),
      });
      const service = serviceOver(port) as unknown as Private;

      const ranked = await service.rankPublicSearchResults('sho', offers);

      expect(ranked.map((offer) => offer._id)).toEqual(['a']);
    });

    it('lets a failing rule read reach the caller', async () => {
      const port = searchPort({
        findSearchRankingRules: jest.fn().mockRejectedValue(new Error('down')),
      });
      const service = serviceOver(port) as unknown as Private;

      await expect(
        service.rankPublicSearchResults('shoes', offers),
      ).rejects.toThrow('down');
    });
  });

  it('reads the linked brands for the offer cards from the public CMS port', async () => {
    const findCardBrands = jest.fn().mockResolvedValue([
      {
        _id: '64c000000000000000000001',
        brand_name: 'Brand One',
        logo: 'https://cdn.example/1.png',
      },
    ]);
    const service = serviceOver(searchPort(), {
      findCardBrands,
    }) as unknown as Private;

    await service.projectLinkedBrandPresentation(
      [
        { offer_id: 1, brand_id: '64c000000000000000000001' },
        { offer_id: 2, brand_id: '64c000000000000000000001' },
      ],
      { preserveAdminPartnerFallback: false, customerName: false },
    );

    expect(findCardBrands.mock.calls).toEqual([[['64c000000000000000000001']]]);
  });
});
