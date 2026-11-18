import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import { MongoOfferBrowseReadAdapter } from './offer-browse-read.mongo.adapter';
import {
  DEDUPE_KEYS,
  DETAIL_KEYS,
  describeOfferBrowseReadPortContract,
} from './offer-browse-read.port.contract';
import type { OfferBrowseQuery } from './offer-browse-read.port';
import { PUBLIC_OFFER_LIST_SELECT } from './public-offer-fields';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from './testing/fake-offer-store';

/**
 * The browse read port contract on an in-memory fake (#6463 Part 10). CI runs
 * this file. `offer-browse-read.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over a model that has `find`, `findOne`, `findById` and
 * `countDocuments`, with `select`, `sort`, `skip`, `limit`, `lean` and `exec`
 * (the `browse` mode of the fake). An option added to a call is a missing
 * method and fails. The fake keeps the unique `{ source, offer_id }` pair the
 * real collection has, reads filters as MongoDB does (an `_id` given as text is
 * the ObjectId Mongoose casts it to), and answers a read that never called
 * `lean()` with a document, so an adapter that hands a document out fails.
 */
describe('MongoOfferBrowseReadAdapter on the fake store (CI)', () => {
  const store = fakeOfferStore({
    uniqueKeys: [['source', 'offer_id']],
    browse: true,
  });

  describeOfferBrowseReadPortContract('fake store', () => ({
    port: () => new MongoOfferBrowseReadAdapter(store.model as never),
    reset: async () => store.clear(),
    insertOffers: async (docs) =>
      store.insert(docs.map((doc) => storedWithObjectIds(doc, ['brand_id']))),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () =>
      new MongoOfferBrowseReadAdapter(brokenOfferStore() as never),
    fillsSchemaDefaults: false,
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => store.clear());
    const port = () => new MongoOfferBrowseReadAdapter(store.model as never);

    const LIVE = {
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      cashback_allowed: { $ne: false },
    };
    const NO_RULES: OfferBrowseQuery = {
      scope: { kind: 'public' },
      search: '',
      category: '',
      country: undefined,
    };
    const first = '64c000000000000000000001';
    const second = '64c000000000000000000002';

    it('sends the public page with the live rule, the public fields, the id order, the window and no lean', async () => {
      await port().findPage(NO_RULES, { skip: 20, limit: 10, excludeIds: [] });

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: LIVE,
          select: PUBLIC_OFFER_LIST_SELECT,
          sort: { _id: 1 },
          skip: 20,
          limit: 10,
        },
      ]);
      expect(store.calls[0].lean).toBeUndefined();
      expect(customerLiveOfferClauses()).toEqual(LIVE);
    });

    it('sends the admin page with no select, the three-key order and the filter keys in the order the service built them', async () => {
      const query: OfferBrowseQuery = {
        scope: {
          kind: 'admin',
          status: 'pending_review',
          source: 'manual',
          market: ' vn ',
          countrySet: ['TH'],
        },
        search: ' Zeta ',
        category: 'Electronics',
        country: 'TH',
      };

      await port().findPage(query, { skip: 0, limit: 5, excludeIds: [first] });

      const label = { $regex: 'Electronics', $options: 'i' };
      const country = {
        $or: [
          { is_global: true },
          { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
        ],
      };
      const text = { $regex: ' Zeta ', $options: 'i' };
      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: {
            $or: [
              { offer_name: text },
              { offer_name_display: text },
              { partner_display_name: text },
              { categories: text },
              { lookup_value: text },
              { countries: text },
            ],
            $and: [
              {
                $or: [
                  { categories: label },
                  {
                    'offer_display_tags.brand_category_enabled': true,
                    'offer_display_tags.brand_category_label': label,
                  },
                ],
              },
              country,
              country,
              { countries_iso: { $in: ['VN', 'INTERNATIONAL', 'GLOBAL'] } },
            ],
            status: 'pending_review',
            source: 'manual',
            _id: { $nin: [first] },
          },
          sort: { datetime_created: -1, offer_name_display: 1, offer_name: 1 },
          skip: 0,
          limit: 5,
        },
      ]);
      expect(store.calls[0].select).toBeUndefined();
      expect(Object.keys(store.calls[0].filter)).toEqual([
        '$or',
        '$and',
        'status',
        'source',
        '_id',
      ]);
    });

    it('adds the number and the id of a search only when the trimmed text is one', async () => {
      await port().findMarketDedupeCandidates({ ...NO_RULES, search: ' 42 ' });
      await port().findMarketDedupeCandidates({ ...NO_RULES, search: first });
      await port().findMarketDedupeCandidates({ ...NO_RULES, search: '42x' });

      const arms = (index: number) =>
        (store.calls[index].filter.$or as Record<string, unknown>[]).slice(5);
      expect(arms(0)).toEqual([{ offer_id: 42 }]);
      // The id's leading digits are no whole number, so only the id arm is added.
      expect(arms(1)).toEqual([{ _id: new Types.ObjectId(first) }]);
      expect(arms(2)).toEqual([]);
    });

    it('sends the count with the filter of the page and the excluded ids last, and no other option', async () => {
      await port().countMatching({ ...NO_RULES, category: 'Food' }, [
        first,
        second,
      ]);

      expect(store.calls).toEqual([
        {
          method: 'countDocuments',
          filter: {
            $and: [
              {
                $or: [
                  { categories: { $regex: 'Food', $options: 'i' } },
                  {
                    'offer_display_tags.brand_category_enabled': true,
                    'offer_display_tags.brand_category_label': {
                      $regex: 'Food',
                      $options: 'i',
                    },
                  },
                ],
              },
            ],
            ...LIVE,
            _id: { $nin: [first, second] },
          },
        },
      ]);
    });

    it('sends the dedupe read with the filter of the page, the dedupe fields and a lean read', async () => {
      await port().findMarketDedupeCandidates({ ...NO_RULES, country: 'TH' });

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: {
            $and: [
              {
                $or: [
                  { is_global: true },
                  {
                    countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
                  },
                ],
              },
            ],
            ...LIVE,
          },
          select: DEDUPE_KEYS.join(' '),
          lean: true,
        },
      ]);
    });

    it('sends the live-id read with the ids as they came, the live rule and the id field', async () => {
      await port().findLiveOfferIds([first, 'offer-2']);

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: { _id: { $in: [first, 'offer-2'] }, ...ACTIVE_OFFER_FILTER },
          select: '_id',
          lean: true,
        },
      ]);
    });

    it('sends the public detail read with the id as it came, the live rule, the manual and number conditions and the detail fields', async () => {
      await port().findPublicDetail(first);

      expect(store.calls).toHaveLength(1);
      const [call] = store.calls;
      expect(call).toMatchObject({
        method: 'findOne',
        filter: {
          _id: first,
          ...LIVE,
          source: { $ne: 'manual' },
          offer_id: { $type: 'number', $gt: 0 },
          merchant_id: { $type: 'number', $gt: 0 },
        },
        lean: true,
      });
      expect(call.select!.split(' ').sort()).toEqual([...DETAIL_KEYS].sort());
    });

    it('sends the admin detail read as a lean find by id', async () => {
      await port().findAdminDetail(first);

      expect(store.calls).toEqual([
        { method: 'findById', filter: { _id: first }, lean: true },
      ]);
    });

    it('keeps an ObjectId out of the rows it hands out, nested ones too', async () => {
      store.insert([
        storedWithObjectIds(
          {
            _id: first,
            offer_id: 1,
            source: 'involve',
            brand_id: '64c000000000000000000900',
            offer_name: 'Shop',
            product_type: [{ name: 'All', owner: new Types.ObjectId(second) }],
          },
          ['brand_id'],
        ),
      ]);

      const [row] = await port().findPage(NO_RULES, {
        skip: 0,
        limit: 1,
        excludeIds: [],
      });
      expect(row._id).toBe(first);
      expect(row.brand_id).toBe('64c000000000000000000900');
      const detail = await port().findAdminDetail(first);
      expect(detail!.brand_id).toBe('64c000000000000000000900');
      expect((detail!.product_type as { owner: unknown }[])[0].owner).toBe(
        second,
      );
    });

    it('logs nothing on any level, whether a read answers or fails', async () => {
      const levels = [
        'log',
        'error',
        'warn',
        'debug',
        'verbose',
        'fatal',
      ] as const;
      const consoles = [
        'log',
        'info',
        'warn',
        'error',
        'debug',
        'trace',
      ] as const;
      const spies = [
        ...levels.map((level) =>
          jest.spyOn(Logger.prototype, level).mockImplementation(),
        ),
        ...levels.map((level) =>
          jest.spyOn(Logger, level).mockImplementation(),
        ),
        ...consoles.map((method) =>
          jest.spyOn(console, method).mockImplementation(),
        ),
      ];
      try {
        store.insert([
          storedWithObjectIds(
            { _id: first, offer_id: 1, source: 'involve', offer_name: 'Shop' },
            [],
          ),
        ]);
        const query: OfferBrowseQuery = {
          scope: { kind: 'public' },
          search: 'shop',
          category: 'Food',
          country: 'TH',
        };
        const page = { skip: 0, limit: 5, excludeIds: [second] };
        for (const adapter of [
          port(),
          new MongoOfferBrowseReadAdapter(brokenOfferStore() as never),
        ]) {
          await Promise.allSettled([
            adapter.findMarketDedupeCandidates(query),
            adapter.findPage(query, page),
            adapter.findPage({ ...query, scope: { kind: 'admin' } }, page),
            adapter.countMatching(query, [second]),
            adapter.findLiveOfferIds([first]),
            adapter.findPublicDetail(first),
            adapter.findAdminDetail(first),
          ]);
        }

        const calls = spies.map((spy) => spy.mock.calls);
        expect(inspect(calls, { depth: 10 })).toBe(
          inspect(
            spies.map(() => []),
            { depth: 10 },
          ),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });

    // The shared contract expects "some error" from the broken store, because
    // MongoDB's own failure has another message. On the fake that also admits
    // a TypeError from a chain method the broken store lacks, so the store's
    // own error is pinned here, for every read of the port (#6463 Part 12).
    it('fails every read with the store error, never a TypeError from a method the broken store lacks', async () => {
      const broken = new MongoOfferBrowseReadAdapter(
        brokenOfferStore() as never,
      );
      const admin: OfferBrowseQuery = {
        ...NO_RULES,
        scope: { kind: 'admin' },
      };
      const page = { skip: 0, limit: 5, excludeIds: [] };
      const reads: Record<string, () => Promise<unknown>> = {
        findMarketDedupeCandidates: () =>
          broken.findMarketDedupeCandidates(NO_RULES),
        findPage: () => broken.findPage(NO_RULES, page),
        findPageForAdmin: () => broken.findPage(admin, page),
        countMatching: () => broken.countMatching(NO_RULES, []),
        findLiveOfferIds: () => broken.findLiveOfferIds([first]),
        findPublicDetail: () => broken.findPublicDetail(first),
        findAdminDetail: () => broken.findAdminDetail(first),
      };

      const ends: Record<string, string> = {};
      for (const [name, read] of Object.entries(reads)) {
        ends[name] = await read().then(
          () => 'answered',
          (error: unknown) =>
            error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error),
        );
      }

      expect(ends).toEqual(
        Object.fromEntries(
          Object.keys(reads).map((name) => [
            name,
            'Error: database unavailable',
          ]),
        ),
      );
    });

    it('hands a row that is already a plain object through unchanged, as a stand-in model answers', async () => {
      const plain = { _id: 'offer-1', offer_name: 'Plain' };
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'sort', 'skip', 'limit']) {
        query[method] = () => query;
      }
      query.exec = async () => [plain];
      const standIn = { find: () => query };

      const rows = await new MongoOfferBrowseReadAdapter(
        standIn as never,
      ).findPage(NO_RULES, { skip: 0, limit: 1, excludeIds: [] });

      expect(rows).toEqual([plain]);
    });
  });
});
