import { BadRequestException } from '@nestjs/common';

import type { OfferPublicCmsReadPort } from './offer-public-cms-read.port';
import { OfferService } from './offer.service';

/**
 * #6463 Part 8: the public CMS reads, the curated rails, the top brands and
 * their conversion fill go through `OfferPublicCmsReadPort` and through
 * nothing else. The service here holds no model at all, only the port, the
 * cache and the clock, so a read that skipped its port fails on the missing
 * model. CI runs this file; the recorded routes (`offer-public.recorded` and
 * `offer-public-cms.recorded`) prove the same answers on a real store.
 */
type PortStub = { [Method in keyof OfferPublicCmsReadPort]: jest.Mock };

const NOW = new Date('2026-11-15T05:00:00.000Z');
const FILL_WINDOW_START = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
const FILL_CACHE_KEY = 'top_brand_conversion_fill_v1';
const FILL_CACHE_TTL_MS = 10 * 60 * 1000;

function cmsPort(overrides: Partial<PortStub> = {}): PortStub {
  return {
    findHomeBanner: jest.fn().mockResolvedValue(null),
    findPageBanner: jest.fn().mockResolvedValue(null),
    findLegacyAllBrandsBanner: jest.fn().mockResolvedValue(null),
    findTopBrandConfig: jest.fn().mockResolvedValue(null),
    findEnabledLandingRails: jest.fn().mockResolvedValue([]),
    findLiveCardOffersByIds: jest.fn().mockResolvedValue([]),
    findLiveCardOffersByOfferIds: jest.fn().mockResolvedValue([]),
    findCardBrands: jest.fn().mockResolvedValue([]),
    rankApprovedConversionOfferIds: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function cache(stored?: unknown) {
  return {
    get: jest.fn().mockResolvedValue(stored),
    set: jest.fn().mockResolvedValue(undefined),
  };
}

function serviceOver(port: PortStub, cacheManager = cache()) {
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service, { publicCms: port, cacheManager });
  return service;
}

/** A card row as the port answers it: plain, ids as text. */
const card = (n: number, fields: Record<string, unknown> = {}) => ({
  _id: `64c8000000000000000000${String(n).padStart(2, '0')}`,
  offer_id: n,
  offer_name: `Shop ${n}`,
  ...fields,
});
const hexOf = (n: number) => card(n)._id;
const entry = (n: number) => ({ offerId: hexOf(n), cashback: '9%' });

beforeAll(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
});
afterAll(() => {
  jest.useRealTimers();
});

describe('OfferService public CMS on the port alone (#6463 Part 8)', () => {
  describe('getBannerHome', () => {
    it('reads the named market and stops there for a country the public CMS appends', async () => {
      const port = cmsPort();

      await expect(serviceOver(port).getBannerHome('MY')).resolves.toBeNull();
      expect(port.findHomeBanner.mock.calls).toEqual([['MY']]);
    });

    it('keeps the Thai read for a country the public CMS does not append, then the legacy one', async () => {
      const port = cmsPort();

      await serviceOver(port).getBannerHome('SG');
      expect(port.findHomeBanner.mock.calls).toEqual([['SG'], ['TH'], [null]]);
    });

    it('answers the first document the ladder finds, and reads no further', async () => {
      const legacy = { _id: 'legacy', image_1: 'legacy.png' };
      const port = cmsPort({
        findHomeBanner: jest.fn(async (market: string | null) =>
          market === null ? legacy : null,
        ),
      });

      await expect(serviceOver(port).getBannerHome()).resolves.toBe(legacy);
      expect(port.findHomeBanner.mock.calls).toEqual([['TH'], [null]]);
    });

    it('reads nothing for a country no registry names', async () => {
      const port = cmsPort();

      await expect(serviceOver(port).getBannerHome('ZZ')).resolves.toBeNull();
      expect(port.findHomeBanner).not.toHaveBeenCalled();
    });

    it('lets a store failure reach the caller', async () => {
      const failure = new Error('database unavailable');
      const port = cmsPort({
        findHomeBanner: jest.fn().mockRejectedValue(failure),
      });

      await expect(serviceOver(port).getBannerHome('TH')).rejects.toBe(failure);
    });
  });

  describe('getSpecificPageBanner and getAllBrandBanner', () => {
    it('reads the target in each market of the ladder, and no other collection', async () => {
      const port = cmsPort();

      await expect(
        serviceOver(port).getSpecificPageBanner('all-shops', 'SG'),
      ).resolves.toBeNull();
      expect(port.findPageBanner.mock.calls).toEqual([
        ['all-shops', 'SG'],
        ['all-shops', 'TH'],
        ['all-shops', null],
      ]);
      expect(port.findLegacyAllBrandsBanner).not.toHaveBeenCalled();
      expect(port.findHomeBanner).not.toHaveBeenCalled();
    });

    it('falls back to the legacy all-brands collection only for all-brands, and only when nothing was found', async () => {
      const legacy = { _id: 'legacy-all-brands' };
      const port = cmsPort({
        findLegacyAllBrandsBanner: jest.fn().mockResolvedValue(legacy),
      });

      await expect(serviceOver(port).getAllBrandBanner()).resolves.toBe(legacy);
      expect(port.findPageBanner.mock.calls).toEqual([
        ['all-brands', 'TH'],
        ['all-brands', null],
      ]);

      const keyed = { _id: 'keyed' };
      const found = cmsPort({
        findPageBanner: jest.fn().mockResolvedValue(keyed),
        findLegacyAllBrandsBanner: jest.fn().mockResolvedValue(legacy),
      });
      await expect(
        serviceOver(found).getSpecificPageBanner('all-brands'),
      ).resolves.toBe(keyed);
      expect(found.findLegacyAllBrandsBanner).not.toHaveBeenCalled();
    });

    it('falls back to the legacy collection for all-brands in a country no registry names, with no keyed read', async () => {
      const port = cmsPort();

      await serviceOver(port).getSpecificPageBanner('all-brands', 'ZZ');
      expect(port.findPageBanner).not.toHaveBeenCalled();
      expect(port.findLegacyAllBrandsBanner).toHaveBeenCalledTimes(1);
    });

    it('refuses an unknown target with 400 before any read', async () => {
      const port = cmsPort();

      await expect(
        serviceOver(port).getSpecificPageBanner('homepage'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(port.findPageBanner).not.toHaveBeenCalled();
      expect(port.findLegacyAllBrandsBanner).not.toHaveBeenCalled();
    });
  });

  describe('getDisplayTopBrands', () => {
    it('reads the market curation, then the legacy one, and stops at the first found', async () => {
      const port = cmsPort({
        findTopBrandConfig: jest.fn(async (market: string | null) =>
          market === 'VN' ? { brandsDesktop: [entry(1)] } : null,
        ),
        findLiveCardOffersByIds: jest.fn().mockResolvedValue([card(1)]),
      });

      await serviceOver(port).getDisplayTopBrands('VN');
      expect(port.findTopBrandConfig.mock.calls).toEqual([['VN']]);

      const legacy = cmsPort();
      await serviceOver(legacy).getDisplayTopBrands('VN');
      expect(legacy.findTopBrandConfig.mock.calls).toEqual([['VN'], [null]]);
    });

    it('reads no ranking, no cache and no offer for a market with no curation other than TH', async () => {
      const port = cmsPort();
      const cacheManager = cache();

      await expect(
        serviceOver(port, cacheManager).getDisplayTopBrands('VN'),
      ).resolves.toEqual({ data: [], dataDesktop: [], dataMobile: [] });
      expect(cacheManager.get).not.toHaveBeenCalled();
      expect(port.rankApprovedConversionOfferIds).not.toHaveBeenCalled();
      expect(port.findLiveCardOffersByIds).not.toHaveBeenCalled();
    });

    it('fills TH with no curation at all from the ranking', async () => {
      const port = cmsPort({
        rankApprovedConversionOfferIds: jest.fn().mockResolvedValue([5]),
        findLiveCardOffersByOfferIds: jest.fn().mockResolvedValue([card(5)]),
      });

      const result = await serviceOver(port).getDisplayTopBrands('TH');
      expect(result.dataDesktop.map((shown) => shown.offer_id)).toEqual([5]);
      expect(port.findLiveCardOffersByIds).not.toHaveBeenCalled();
    });

    it('reads the cards of the curated ids once, desktop then mobile, each id once', async () => {
      const port = cmsPort({
        findTopBrandConfig: jest.fn().mockResolvedValue({
          brandsDesktop: [entry(2), entry(1)],
          brandsMobile: [entry(1), entry(3)],
        }),
      });

      await serviceOver(port, cache([])).getDisplayTopBrands('TH');
      expect(port.findLiveCardOffersByIds.mock.calls).toEqual([
        [[hexOf(2), hexOf(1), hexOf(3)]],
      ]);
    });

    it('reads the brands of the cards once each, and no brand when no card names one', async () => {
      const port = cmsPort({
        findTopBrandConfig: jest.fn().mockResolvedValue({
          brandsDesktop: [entry(1), entry(2), entry(3)],
        }),
        findLiveCardOffersByIds: jest
          .fn()
          .mockResolvedValue([
            card(1, { brand_id: 'brand-a' }),
            card(2, { brand_id: 'brand-a' }),
            card(3),
          ]),
        findCardBrands: jest
          .fn()
          .mockResolvedValue([{ _id: 'brand-a', brand_name: 'Brand A' }]),
      });

      const result = await serviceOver(port, cache([])).getDisplayTopBrands(
        'TH',
      );
      expect(port.findCardBrands.mock.calls).toEqual([[['brand-a']]]);
      expect(result.dataDesktop.map((shown) => shown.brand)).toEqual([
        'Brand A',
        'Brand A',
        'Shop 3',
      ]);

      const plain = cmsPort({
        findTopBrandConfig: jest
          .fn()
          .mockResolvedValue({ brandsDesktop: [entry(3)] }),
        findLiveCardOffersByIds: jest.fn().mockResolvedValue([card(3)]),
      });
      await serviceOver(plain, cache([])).getDisplayTopBrands('TH');
      expect(plain.findCardBrands).not.toHaveBeenCalled();
    });

    it('ranks on a cache miss: the window of 90 days, 50 candidates, the numbers alone cached for 10 minutes', async () => {
      const port = cmsPort({
        rankApprovedConversionOfferIds: jest
          .fn()
          .mockResolvedValue([7, '8', 9, null]),
      });
      const cacheManager = cache(undefined);

      await serviceOver(port, cacheManager).getDisplayTopBrands('TH');

      expect(cacheManager.get).toHaveBeenCalledWith(FILL_CACHE_KEY);
      expect(port.rankApprovedConversionOfferIds.mock.calls).toEqual([
        [FILL_WINDOW_START, 50],
      ]);
      expect(cacheManager.set).toHaveBeenCalledWith(
        FILL_CACHE_KEY,
        [7, 9],
        FILL_CACHE_TTL_MS,
      );
      expect(port.findLiveCardOffersByOfferIds.mock.calls).toEqual([[[7, 9]]]);
    });

    it('reads no ranking on a cache hit', async () => {
      const port = cmsPort({
        findLiveCardOffersByOfferIds: jest.fn().mockResolvedValue([card(11)]),
      });

      const result = await serviceOver(port, cache([11])).getDisplayTopBrands(
        'TH',
      );
      expect(port.rankApprovedConversionOfferIds).not.toHaveBeenCalled();
      expect(port.findLiveCardOffersByOfferIds.mock.calls).toEqual([[[11]]]);
      expect(result.dataDesktop.map((shown) => shown.offer_id)).toEqual([11]);
    });

    it('caches an empty ranking too, and reads no offer for it', async () => {
      const port = cmsPort();
      const cacheManager = cache(undefined);

      await serviceOver(port, cacheManager).getDisplayTopBrands('TH');
      expect(cacheManager.set).toHaveBeenCalledWith(
        FILL_CACHE_KEY,
        [],
        FILL_CACHE_TTL_MS,
      );
      expect(port.findLiveCardOffersByOfferIds).not.toHaveBeenCalled();
    });

    it('caches nothing when the ranking fails, and the failure reaches the caller', async () => {
      const failure = new Error('database unavailable');
      const port = cmsPort({
        rankApprovedConversionOfferIds: jest.fn().mockRejectedValue(failure),
      });
      const cacheManager = cache(undefined);

      await expect(
        serviceOver(port, cacheManager).getDisplayTopBrands('TH'),
      ).rejects.toBe(failure);
      expect(cacheManager.set).not.toHaveBeenCalled();
    });

    it('fills in ranking order, skips curated and missing offers, and stops at ten', async () => {
      const ranked = [1, 99, ...Array.from({ length: 12 }, (_, i) => 20 + i)];
      const port = cmsPort({
        findTopBrandConfig: jest
          .fn()
          .mockResolvedValue({ brandsDesktop: [entry(1)], brandsMobile: [] }),
        findLiveCardOffersByIds: jest.fn().mockResolvedValue([card(1)]),
        // Answered in no particular order; 99 has no live offer.
        findLiveCardOffersByOfferIds: jest.fn().mockResolvedValue(
          ranked
            .filter((n) => n !== 99)
            .reverse()
            .map((n) => card(n)),
        ),
      });

      const result = await serviceOver(port, cache(ranked)).getDisplayTopBrands(
        'TH',
      );
      expect(result.dataDesktop.map((shown) => shown.offer_id)).toEqual([
        1, 20, 21, 22, 23, 24, 25, 26, 27, 28,
      ]);
      expect(result.dataMobile.map((shown) => shown.offer_id)).toEqual([
        20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
      ]);
      expect(result.data).toBe(result.dataDesktop);
    });
  });

  describe('getDisplayLandingRails', () => {
    it('reads the market rails, then the legacy ones only when the market has none', async () => {
      const port = cmsPort();

      await expect(
        serviceOver(port).getDisplayLandingRails('VN'),
      ).resolves.toEqual({ data: [] });
      expect(port.findEnabledLandingRails.mock.calls).toEqual([['VN'], [null]]);
      expect(port.findLiveCardOffersByIds).not.toHaveBeenCalled();

      const named = cmsPort({
        findEnabledLandingRails: jest
          .fn()
          .mockResolvedValue([{ railId: 'vn', brandsDesktop: [] }]),
      });
      await expect(
        serviceOver(named).getDisplayLandingRails('VN'),
      ).resolves.toMatchObject({
        data: [{ railId: 'vn', dataDesktop: [], dataMobile: [] }],
      });
      expect(named.findEnabledLandingRails.mock.calls).toEqual([['VN']]);
      // A rail set that names no offer reads no card (no recorded step does).
      expect(named.findLiveCardOffersByIds).not.toHaveBeenCalled();
    });

    it('orders the rails by position, then rail id, and reads every rail card once', async () => {
      const port = cmsPort({
        findEnabledLandingRails: jest.fn().mockResolvedValue([
          { railId: 'travel', position: 1, brandsDesktop: [entry(2)] },
          { railId: 'top', position: 0, brandsDesktop: [entry(1)] },
          {
            railId: 'beauty',
            position: 1,
            brandsDesktop: [entry(3)],
            brandsMobile: [entry(2)],
          },
        ]),
        findLiveCardOffersByIds: jest
          .fn()
          .mockResolvedValue([card(1), card(2), card(3)]),
      });

      const { data } = await serviceOver(port).getDisplayLandingRails('TH');
      expect(data.map((rail) => rail.railId)).toEqual([
        'top',
        'beauty',
        'travel',
      ]);
      expect(port.findLiveCardOffersByIds.mock.calls).toEqual([
        [[hexOf(1), hexOf(3), hexOf(2)]],
      ]);
    });
  });
});
