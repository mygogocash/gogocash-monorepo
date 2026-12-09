import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandGroupingAdapter } from './brand-grouping.mongo.adapter';
import type { BrandGroupingPort } from './brand-grouping.port';
import {
  ADAPTER_CASES,
  FROZEN_AT,
} from './testing/brand-grouping-adapter-calls';
import { FakeBrandGroupingStore } from './testing/fake-brand-grouping-models';

/**
 * #6402 Part 37: the exact calls `MongoBrandGroupingAdapter` sends. Each
 * method runs over the fake models, which log every call: the model, the
 * method, the arguments as exact JSON text in their key order (so the filter,
 * update, projection, sort, limit, options and the number of arguments are
 * pinned) and the chain in the order it was built (`lean`, `exec`, `session`).
 * Every call is the one `BrandGroupingService` sent before the move, and each
 * method that takes a transaction token is run once without one and once in a
 * run, where its `.session()` and options name the run's session.
 *
 * It also pins what the two creates do with a duplicate key (11000, 11001 and
 * a duplicate among `writeErrors`), that they and only they translate it, and
 * that a method that cannot even build its query rejects.
 */
const adapterOn = (store: FakeBrandGroupingStore) =>
  new MongoBrandGroupingAdapter(
    store.offerModel as never,
    store.brandModel as never,
    store.groupingModel as never,
    store.routeModel as never,
  );

describe('MongoBrandGroupingAdapter: the calls it sends (#6402 Part 37)', () => {
  beforeEach(() => {
    // Only Date is faked: the `updatedAt` a touch sends is the frozen time.
    jest.useFakeTimers({
      now: FROZEN_AT,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  describe.each(ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s',
    (_name, c) => {
      it('sends the call the service sent, without a token', async () => {
        const store = FakeBrandGroupingStore.working();
        const port = adapterOn(store);
        const prepared = await c.prepare?.(store, port);
        store.clear();

        await c.run(port, null, prepared);

        expect(store.calls).toEqual(c.calls(false, prepared));
      });

      if (c.takesToken) {
        it('sends the same call in the transaction of the token', async () => {
          const store = FakeBrandGroupingStore.working();
          const port = adapterOn(store);
          const prepared = await c.prepare?.(store, port);
          store.clear();

          await new MongoTransactionAdapter(store.connection as never).run(
            async (tx) => {
              await c.run(port, tx, prepared);
            },
          );

          expect(store.calls).toEqual(c.calls(true, prepared));
        });
      }
    },
  );

  describe('duplicateHeldElsewhere with no Involve campaign among the rows', () => {
    it.each([
      ['no rows', []],
      [
        'a row of another source',
        [{ _id: 'a'.repeat(24), source: 'accesstrade' }],
      ],
    ])('sends no call for %s', async (_name, rows) => {
      const store = FakeBrandGroupingStore.working();
      const port = adapterOn(store);
      store.clear();

      await expect(
        port.duplicateHeldElsewhere(rows, 'b'.repeat(24), null),
      ).resolves.toBeNull();

      expect(store.calls).toEqual([]);
    });
  });

  describe('offersSplitFromDuplicate and holdDuplicates with no Involve campaign among the rows (#6402 Part 39)', () => {
    const NO_CAMPAIGN: Array<[string, Array<Record<string, unknown>>]> = [
      ['no rows', []],
      [
        'a row of another source',
        [{ _id: 'a'.repeat(24), source: 'accesstrade', offer_id: 8001 }],
      ],
      [
        'an Involve row with no campaign id',
        [{ _id: 'c'.repeat(24), source: 'involve' }],
      ],
    ];

    it.each(NO_CAMPAIGN)(
      'offersSplitFromDuplicate sends no call for %s',
      async (_name, rows) => {
        const store = FakeBrandGroupingStore.working();
        const port = adapterOn(store);
        store.clear();

        await expect(
          port.offersSplitFromDuplicate(rows as never, 'b'.repeat(24)),
        ).resolves.toEqual(new Set());

        expect(store.calls).toEqual([]);
      },
    );

    it.each(NO_CAMPAIGN)(
      'holdDuplicates sends no call for %s',
      async (_name, rows) => {
        const store = FakeBrandGroupingStore.working();
        const port = adapterOn(store);
        store.clear();

        await expect(
          port.holdDuplicates(rows as never, 'b'.repeat(24), null),
        ).resolves.toBe(true);

        expect(store.calls).toEqual([]);
      },
    );

    it.each(NO_CAMPAIGN)(
      'holdDuplicates refuses a token no unit made for %s, sending no call',
      async (_name, rows) => {
        const store = FakeBrandGroupingStore.working();
        const port = adapterOn(store);
        store.clear();

        await expect(
          port.holdDuplicates(rows as never, 'b'.repeat(24), {
            kind: 'transaction-token',
          } as never),
        ).rejects.toThrow('not a MongoDB transaction token');

        expect(store.calls).toEqual([]);
      },
    );
  });

  describe('a duplicate key', () => {
    const NEW_BRAND = {
      _id: '6437b2000000000000000002',
      brand_name: 'Synthetic Brand',
      brand_slug: 'synthetic_brand',
      default_country: 'TH',
    };
    const NEW_GROUPING = {
      request_id: 'req-1',
      payload_hash: 'hash-1',
      country: 'TH',
      brand_id: '6437b2000000000000000002',
      brand_created: true,
      links: [],
      brand_before: null,
      brand_after: { brand_name: 'Synthetic Brand' },
      status: 'applied' as const,
      applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
      applied_at: new Date('2026-11-20T05:00:00.000Z'),
    };
    const creates: Array<
      [string, (port: BrandGroupingPort, tx: never) => Promise<unknown>]
    > = [
      ['createBrand', (p, tx) => p.createBrand(NEW_BRAND, tx)],
      ['createGrouping', (p, tx) => p.createGrouping(NEW_GROUPING, tx)],
    ];
    const duplicates: Array<[string, unknown]> = [
      ['code 11000', Object.assign(new Error('E11000'), { code: 11000 })],
      ['code 11001', Object.assign(new Error('E11001'), { code: 11001 })],
      [
        'a duplicate among writeErrors',
        { writeErrors: [{ code: 12 }, { code: 11000 }] },
      ],
      [
        'a duplicate among writeErrors, as an entry of err',
        { writeErrors: [{ err: { code: 11000 } }] },
      ],
    ];
    const others: Array<[string, unknown]> = [
      ['a store error', new Error('mongo down')],
      ['another code', Object.assign(new Error('refused'), { code: 91 })],
      ['a code that is text', Object.assign(new Error('x'), { code: '11000' })],
      ['a write error that is not one', { writeErrors: [{ code: 12 }] }],
    ];

    /** An adapter whose models fail every write with `error`. */
    const failing = (error: unknown) => {
      const store = FakeBrandGroupingStore.working();
      const reject = jest.fn().mockRejectedValue(error);
      const adapter = new MongoBrandGroupingAdapter(
        { updateOne: reject } as never,
        { create: reject } as never,
        { create: reject } as never,
        {} as never,
      );
      return { adapter, store, reject };
    };

    describe.each(creates)('%s', (_name, create) => {
      it.each(duplicates)(
        'rejects with DuplicateKeyError for %s, holding the store error as its cause, outside a run',
        async (_label, error) => {
          const { adapter, reject } = failing(error);

          const outcome = await Promise.allSettled([
            create(adapter, null as never),
          ]);

          expect(outcome[0].status).toBe('rejected');
          const reason = (outcome[0] as PromiseRejectedResult).reason;
          expect(reason).toBeInstanceOf(DuplicateKeyError);
          expect(reason.cause).toBe(error);
          expect(reject).toHaveBeenCalledTimes(1);
        },
      );

      it.each(duplicates)(
        'in a run, with %s, ends the run with DuplicateKeyError after one attempt',
        async (_label, error) => {
          const { adapter, store } = failing(error);
          let attempts = 0;

          const outcome = await Promise.allSettled([
            new MongoTransactionAdapter(store.connection as never).run(
              async (tx) => {
                attempts += 1;
                await create(adapter, tx as never);
              },
            ),
          ]);

          expect(attempts).toBe(1);
          const reason = (outcome[0] as PromiseRejectedResult).reason;
          expect(reason).toBeInstanceOf(DuplicateKeyError);
          expect(reason.cause).toBe(error);
        },
      );

      it.each(others)(
        'lets %s leave as the store threw it, in a run and outside one',
        async (_label, error) => {
          const outside = failing(error);
          const first = await Promise.allSettled([
            create(outside.adapter, null as never),
          ]);
          expect((first[0] as PromiseRejectedResult).reason).toBe(error);

          const inside = failing(error);
          const second = await Promise.allSettled([
            new MongoTransactionAdapter(inside.store.connection as never).run(
              async (tx) => {
                await create(inside.adapter, tx as never);
              },
            ),
          ]);
          expect((second[0] as PromiseRejectedResult).reason).toBe(error);
        },
      );
    });

    it('is translated by the two creates only: any other write lets a duplicate code leave as it came', async () => {
      const error = Object.assign(new Error('E11000'), { code: 11000 });
      const { adapter } = failing(error);
      const writes: Array<() => Promise<unknown>> = [
        () =>
          adapter.moveLink(
            '6437a1000000000000000001',
            null,
            '6437b2000000000000000002',
            null,
          ),
        () =>
          adapter.revertLink(
            '6437a1000000000000000001',
            '6437b2000000000000000002',
            null,
            null,
          ),
      ];

      const outcomes = await Promise.allSettled(writes.map((write) => write()));

      for (const outcome of outcomes) {
        expect((outcome as PromiseRejectedResult).reason).toBe(error);
      }
    });
  });

  describe('logging', () => {
    it('no method logs anything: not on any of the six Nest levels, on an instance or on the static logger, nor on the console', async () => {
      const levels = [
        'log',
        'error',
        'warn',
        'debug',
        'verbose',
        'fatal',
      ] as const;
      const spies = [
        ...levels.map((level) =>
          jest.spyOn(Logger.prototype, level).mockImplementation(),
        ),
        ...levels.map((level) =>
          jest.spyOn(Logger, level).mockImplementation(),
        ),
        ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
          jest.spyOn(console, method).mockImplementation(),
        ),
      ];
      try {
        // The one method that answers at once is no case of the table.
        adapterOn(FakeBrandGroupingStore.working()).newBrandId();
        for (const c of ADAPTER_CASES) {
          const outside = FakeBrandGroupingStore.working();
          const outsidePort = adapterOn(outside);
          await c.run(
            outsidePort,
            null,
            await c.prepare?.(outside, outsidePort),
          );
          if (c.takesToken) {
            const inside = FakeBrandGroupingStore.working();
            const insidePort = adapterOn(inside);
            const prepared = await c.prepare?.(inside, insidePort);
            await new MongoTransactionAdapter(inside.connection as never).run(
              async (tx) => {
                await c.run(insidePort, tx, prepared);
              },
            );
          }
        }
        expect(spies.length).toBe(17);
        expect(
          inspect(
            spies.flatMap((spy) => spy.mock.calls),
            { depth: 10 },
          ),
        ).toBe('[]');
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });

  describe('a brand copy', () => {
    it('is refused when this adapter did not make it, before any model is called', async () => {
      const store = FakeBrandGroupingStore.working();
      const port = adapterOn(store);
      const foreign = { kind: 'brand-copy' as const };

      const outcomes = await Promise.allSettled([
        port.reinsertBrand(foreign, null),
        port.putBrandBack(foreign),
      ]);

      expect(outcomes.map((outcome) => outcome.status)).toEqual([
        'rejected',
        'rejected',
      ]);
      for (const outcome of outcomes) {
        const reason = (outcome as PromiseRejectedResult).reason;
        expect(reason).toBeInstanceOf(TypeError);
        expect(reason.message).toBe('not a MongoDB brand copy');
      }
      expect(store.calls).toEqual([]);
    });
  });

  describe('a query that cannot even be built', () => {
    it('rejects, and does not throw at once, for an id that is not an ObjectId', async () => {
      const store = FakeBrandGroupingStore.working();
      const port = adapterOn(store);
      const started: Array<() => Promise<unknown>> = [
        () => port.findGrouping('not-an-id'),
        () => port.offersByIds(['not-an-id'], 'planner'),
        () => port.offersOfBrand('not-an-id', 'markets'),
        () => port.offersOfBrands(['not-an-id']),
        () => port.brandById('not-an-id'),
        () => port.brandsByIds(['not-an-id']),
        () => port.routesBetween(['not-an-id'], []),
        () => port.countLinks('not-an-id', null),
        () => port.moveLink('not-an-id', null, 'also-not', null),
        () => port.deleteBrand('not-an-id', null),
        () => port.discardGrouping('not-an-id'),
      ];

      const outcomes = await Promise.allSettled(
        started.map((start) => {
          // A call that threw at once would end the test here, not settle.
          return start();
        }),
      );

      expect(outcomes.map((o) => o.status)).toEqual(
        started.map(() => 'rejected'),
      );
      expect(store.calls).toEqual([]);
    });

    it('rejects NoSQL injection payloads in findGroupingByRequest and listGroupings before querying', async () => {
      const store = FakeBrandGroupingStore.working();
      const port = adapterOn(store);

      await expect(
        port.findGroupingByRequest({ $ne: null } as never),
      ).rejects.toThrow(/not valid/);
      await expect(
        port.listGroupings(
          { by: 'market', market: { $ne: null } } as never,
          10,
        ),
      ).rejects.toThrow(/not valid/);
      await expect(
        port.listGroupings({ by: 'market', market: 'TH' }, { $gt: 0 } as never),
      ).rejects.toThrow(/not valid/);
      expect(store.calls).toEqual([]);
    });
  });
});
