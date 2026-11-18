import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoOfferCategoryReadAdapter } from './offer-category-read.mongo.adapter';
import { describeOfferCategoryReadPortContract } from './offer-category-read.port.contract';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from './testing/fake-offer-store';

/**
 * The category read port contract on an in-memory fake (#6463 Part 9). CI runs
 * this file. `offer-category-read.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over a model that has `find` with `select`, `sort`,
 * `maxTimeMS`, `lean` and `exec` only. The fake keeps the unique category name
 * the real collection has, reads filters as MongoDB does, and throws on a
 * filter operator it does not know.
 */
describe('MongoOfferCategoryReadAdapter on the fake store (CI)', () => {
  const store = fakeOfferStore({ uniqueKeys: [['name']] });

  describeOfferCategoryReadPortContract('fake store', () => ({
    port: () => new MongoOfferCategoryReadAdapter(store.model as never),
    reset: async () => store.clear(),
    insertCategories: async (docs) =>
      store.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () =>
      new MongoOfferCategoryReadAdapter(brokenOfferStore() as never),
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => store.clear());

    const ACTIVE = [
      { lifecycle_status: 'active' },
      { lifecycle_status: { $exists: false } },
    ];

    it('sends the list read with the lifecycle rule and no select, sort or time bound', async () => {
      const port = new MongoOfferCategoryReadAdapter(store.model as never);

      await port.findActive('');
      await port.findActive('food+');

      expect(store.calls).toEqual([
        { method: 'find', filter: { $or: ACTIVE } },
        {
          method: 'find',
          filter: { $or: ACTIVE, name: { $regex: 'food\\+', $options: 'i' } },
        },
      ]);
    });

    it('sends the summary read with four fields and a five second bound', async () => {
      const port = new MongoOfferCategoryReadAdapter(store.model as never);

      await port.findActiveForSummary('food');

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: { $or: ACTIVE, name: { $regex: 'food', $options: 'i' } },
          select: '_id name sort_order createdAt',
          maxTimeMS: 5_000,
        },
      ]);
    });

    it('sends the by-name read with the lifecycle rule, the whole trimmed name, four fields and a two second bound', async () => {
      const port = new MongoOfferCategoryReadAdapter(store.model as never);

      await port.findActiveByName('  Health+Beauty ');

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: {
            $or: ACTIVE,
            name: { $regex: '^\\s*Health\\+Beauty\\s*$', $options: 'i' },
          },
          select: '_id name sort_order createdAt',
          maxTimeMS: 2_000,
        },
      ]);
    });

    it('logs nothing on any level when the by-name read answers or fails (#6463 Part 10)', async () => {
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
            { _id: '64c000000000000000000001', name: 'Food' },
            [],
          ),
        ]);
        for (const adapter of [
          new MongoOfferCategoryReadAdapter(store.model as never),
          new MongoOfferCategoryReadAdapter(brokenOfferStore() as never),
        ]) {
          await Promise.allSettled([adapter.findActiveByName('food')]);
        }

        expect(
          inspect(
            spies.map((spy) => spy.mock.calls),
            { depth: 10 },
          ),
        ).toBe(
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
      const broken = new MongoOfferCategoryReadAdapter(
        brokenOfferStore() as never,
      );
      const reads: Record<string, () => Promise<unknown>> = {
        findActive: () => broken.findActive(''),
        findActiveWithSearch: () => broken.findActive('food'),
        findActiveForSummary: () => broken.findActiveForSummary(''),
        findActiveByName: () => broken.findActiveByName('food'),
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

    it('keeps an ObjectId out of the rows it hands out', async () => {
      store.insert([
        storedWithObjectIds(
          { _id: '64c000000000000000000001', name: 'Food' },
          [],
        ),
      ]);
      const port = new MongoOfferCategoryReadAdapter(store.model as never);

      const [row] = await port.findActive('');
      expect(row._id).toBe('64c000000000000000000001');
      expect(row._id).not.toBeInstanceOf(Types.ObjectId);
    });
  });
});
