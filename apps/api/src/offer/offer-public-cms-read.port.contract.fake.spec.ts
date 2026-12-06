import { Types } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { MongoOfferPublicCmsReadAdapter } from './offer-public-cms-read.mongo.adapter';
import { describeOfferPublicCmsReadPortContract } from './offer-public-cms-read.port.contract';
import {
  brokenPublicCmsModel,
  fakePublicCmsStore,
  type FakeCmsCollection,
} from './testing/fake-public-cms-store';

/**
 * The public CMS read port contract on an in-memory fake (#6463 Part 8). CI
 * runs this file. `offer-public-cms-read.port.contract.mongo.spec.ts` runs
 * the same suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over models that have `findOne`, `find` and
 * `aggregate` with `select`, `lean` and `exec` only: an option added to a
 * call is a missing method and fails. Reads that are not lean answer
 * documents hydrated through the real schemas, so the defaults and empty
 * lists a document reads with are MongoDB's own.
 */
const HEX_ID = /^[a-f0-9]{24}$/i;

function stored(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  for (const field of ['_id', 'brand_id']) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

function adapterOver(models: Record<FakeCmsCollection, unknown>) {
  return new MongoOfferPublicCmsReadAdapter(
    models.banners as never,
    models.all_brand_banners as never,
    models.topbrandconfigs as never,
    models.landingrailconfigs as never,
    models.offers as never,
    MongoBrandReadAdapter.forPublicReads(models.brands as never),
    models.conversions as never,
    models.specific_page_banners as never,
  );
}

describe('MongoOfferPublicCmsReadAdapter on the fake store (CI)', () => {
  const store = fakePublicCmsStore();
  const broken = Object.fromEntries(
    Object.keys(store.models).map((collection) => [
      collection,
      brokenPublicCmsModel(),
    ]),
  ) as Record<FakeCmsCollection, unknown>;

  describeOfferPublicCmsReadPortContract('fake store', () => ({
    port: () => adapterOver(store.models),
    reset: async () => store.clear(),
    insert: async (collection, docs) =>
      store.insert(collection, docs.map(stored)),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () => adapterOver(broken),
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => store.clear());
    const port = () => adapterOver(store.models);
    const CARD_SELECT =
      'brand_id offer_id offer_name offer_name_display logo logo_desktop logo_mobile logo_circle banner banner_mobile commission_store product_type';

    it('sends the home banner read: one hydrated findOne by market, the legacy one by a missing market', async () => {
      await port().findHomeBanner('VN');
      await port().findHomeBanner(null);

      expect(store.calls).toEqual([
        {
          collection: 'banners',
          method: 'findOne',
          filter: { market: 'VN' },
          exec: true,
        },
        {
          collection: 'banners',
          method: 'findOne',
          filter: { market: { $exists: false } },
          exec: true,
        },
      ]);
    });

    it('sends the page banner read with the target first, then the market', async () => {
      await port().findPageBanner('all-shops', 'TH');
      await port().findPageBanner('product-discovery', null);

      expect(store.calls).toEqual([
        {
          collection: 'specific_page_banners',
          method: 'findOne',
          filter: { target: 'all-shops', market: 'TH' },
          exec: true,
        },
        {
          collection: 'specific_page_banners',
          method: 'findOne',
          filter: { target: 'product-discovery', market: { $exists: false } },
          exec: true,
        },
      ]);
      expect(store.calls.map((call) => Object.keys(call.filter ?? {}))).toEqual(
        [
          ['target', 'market'],
          ['target', 'market'],
        ],
      );
    });

    it('answers null and sends nothing for a page banner without the page banner model', async () => {
      const models = { ...store.models, specific_page_banners: undefined };

      await expect(
        adapterOver(models).findPageBanner('all-shops', 'TH'),
      ).resolves.toBeNull();
      expect(store.calls).toEqual([]);
    });

    it('sends the legacy all-brands read with no filter at all', async () => {
      await port().findLegacyAllBrandsBanner();

      expect(store.calls).toEqual([
        {
          collection: 'all_brand_banners',
          method: 'findOne',
          filter: {},
          exec: true,
        },
      ]);
    });

    it('sends the curation read by market, the legacy one by a missing market', async () => {
      await port().findTopBrandConfig('TH');
      await port().findTopBrandConfig(null);

      expect(store.calls).toEqual([
        {
          collection: 'topbrandconfigs',
          method: 'findOne',
          filter: { market: 'TH' },
          exec: true,
        },
        {
          collection: 'topbrandconfigs',
          method: 'findOne',
          filter: { market: { $exists: false } },
          exec: true,
        },
      ]);
    });

    it('sends the rails read with `enabled` first, then the market, hydrated', async () => {
      await port().findEnabledLandingRails('VN');
      await port().findEnabledLandingRails(null);

      expect(store.calls).toEqual([
        {
          collection: 'landingrailconfigs',
          method: 'find',
          filter: { enabled: { $ne: false }, market: 'VN' },
          exec: true,
        },
        {
          collection: 'landingrailconfigs',
          method: 'find',
          filter: { enabled: { $ne: false }, market: { $exists: false } },
          exec: true,
        },
      ]);
      expect(store.calls.map((call) => Object.keys(call.filter ?? {}))).toEqual(
        [
          ['enabled', 'market'],
          ['enabled', 'market'],
        ],
      );
    });

    it('sends the card reads with the ids, then the live rule, the card fields selected, hydrated', async () => {
      const ids = ['64c800000000000000000001', '64c800000000000000000002'];
      await port().findLiveCardOffersByIds(ids);
      await port().findLiveCardOffersByOfferIds([501, 502]);

      expect(store.calls).toEqual([
        {
          collection: 'offers',
          method: 'find',
          filter: { _id: { $in: ids }, ...ACTIVE_OFFER_FILTER },
          select: CARD_SELECT,
          exec: true,
        },
        {
          collection: 'offers',
          method: 'find',
          filter: { offer_id: { $in: [501, 502] }, ...ACTIVE_OFFER_FILTER },
          select: CARD_SELECT,
          exec: true,
        },
      ]);
      expect(store.calls.map((call) => Object.keys(call.filter ?? {}))).toEqual(
        [
          ['_id', ...Object.keys(ACTIVE_OFFER_FILTER)],
          ['offer_id', ...Object.keys(ACTIVE_OFFER_FILTER)],
        ],
      );
    });

    it('sends the brand read lean, with the ids, then `disabled`, the presentation fields selected', async () => {
      const ids = ['64c800000000000000009001'];
      await port().findCardBrands(ids);

      expect(store.calls).toEqual([
        {
          collection: 'brands',
          method: 'find',
          filter: { _id: { $in: ids }, disabled: { $ne: true } },
          select:
            'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset',
          lean: true,
        },
      ]);
    });

    it('sends the ranking as four stages in order: match, group, sort, limit', async () => {
      const since = new Date('2026-08-17T05:00:00.000Z');
      await port().rankApprovedConversionOfferIds(since, 50);

      expect(store.calls).toEqual([
        {
          collection: 'conversions',
          method: 'aggregate',
          pipeline: [
            {
              $match: {
                conversion_status: { $in: ['approved', 'paid'] },
                datetime_conversion: { $gte: since },
              },
            },
            { $group: { _id: '$offer_id', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 50 },
          ],
        },
      ]);
      const [match] = store.calls[0].pipeline ?? [];
      expect(Object.keys(match.$match as object)).toEqual([
        'conversion_status',
        'datetime_conversion',
      ]);
    });
  });
});
