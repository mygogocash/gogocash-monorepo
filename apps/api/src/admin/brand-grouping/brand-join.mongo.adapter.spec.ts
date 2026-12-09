import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandJoinAdapter } from './brand-join.mongo.adapter';
import type { BrandJoinPort, NewJoin } from './brand-join.port';
import {
  FROZEN_AT,
  JOIN_ADAPTER_CASES,
} from './testing/brand-join-adapter-calls';
import { FakeBrandJoinStore } from './testing/fake-brand-join-models';

/**
 * #6402 Part 38: the exact calls `MongoBrandJoinAdapter` sends. Each method
 * runs over the fake models, which log every call: the model, the method, the
 * arguments as exact JSON text in their key order (so the filter, update,
 * projection, limit, options and the number of arguments are pinned) and the
 * chain in the order it was built (`select`, `limit`, `session`, `lean`,
 * `exec`, or an awaited `then`). Every call is the one `BrandJoinService`
 * sent before the move, and each method that takes a transaction token is
 * run once without one and once in a run, where its `.session()` and options
 * name the run's session.
 *
 * It also pins what `createJoin` does with a duplicate key (11000, 11001 and
 * a duplicate among `writeErrors`), that it and only it translates one, that
 * no method logs, and that a method that cannot even build its query
 * rejects.
 */
const adapterOn = (store: FakeBrandJoinStore) =>
  new MongoBrandJoinAdapter(
    store.offerModel as never,
    store.brandModel as never,
    store.joinModel as never,
    store.routeModel as never,
  );

const NEW_JOIN: NewJoin = {
  request_id: 'join-new-1',
  payload_hash: 'hash-new-1',
  partner: 'involve',
  campaign_id: '8001',
  program_id: '6438a1000000000000000005',
  brand_id: '6438b2000000000000000005',
  brand_name: 'Synthetic Brand 5',
  countries: ['TH'],
  program_before: { brand_id: null, status: null, disabled: null },
  status: 'joined',
  joined_by: { id: 'admin-1', label: 'ops@example.invalid' },
  joined_at: new Date('2026-11-20T05:00:00.000Z'),
};
const OFFER = '6438a1000000000000000001';
const BRAND = '6438b2000000000000000002';
const JOIN = '6438c3000000000000000003';

describe('MongoBrandJoinAdapter: the calls it sends (#6402 Part 38)', () => {
  beforeEach(() => {
    // Only Date is faked: the `updatedAt` a hold or a touch sends is the frozen time.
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

  describe.each(JOIN_ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s',
    (_name, c) => {
      it('sends the call the service sent, without a token', async () => {
        const store = FakeBrandJoinStore.working();
        const port = adapterOn(store);

        await c.run(port, null);

        expect(store.calls).toEqual(c.calls(false));
      });

      if (c.takesToken) {
        it('sends the same call in the transaction of the token', async () => {
          const store = FakeBrandJoinStore.working();
          const port = adapterOn(store);

          await new MongoTransactionAdapter(store.connection as never).run(
            async (tx) => {
              await c.run(port, tx);
            },
          );

          expect(store.calls).toEqual(c.calls(true));
        });
      }
    },
  );

  describe('a duplicate key', () => {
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
      const store = FakeBrandJoinStore.working();
      const reject = jest.fn().mockRejectedValue(error);
      const chained = jest.fn(() => ({ lean: () => reject() }));
      const adapter = new MongoBrandJoinAdapter(
        { updateOne: reject } as never,
        { updateOne: reject } as never,
        {
          create: reject,
          deleteOne: reject,
          updateOne: reject,
          findOneAndUpdate: chained,
        } as never,
        {} as never,
      );
      return { adapter, store, reject };
    };

    it.each(duplicates)(
      'createJoin rejects with DuplicateKeyError for %s, holding the store error as its cause, outside a run',
      async (_label, error) => {
        const { adapter, reject } = failing(error);

        const outcome = await Promise.allSettled([
          adapter.createJoin(NEW_JOIN, null),
        ]);

        expect(outcome[0].status).toBe('rejected');
        const reason = (outcome[0] as PromiseRejectedResult).reason;
        expect(reason).toBeInstanceOf(DuplicateKeyError);
        expect(reason.cause).toBe(error);
        expect(reject).toHaveBeenCalledTimes(1);
      },
    );

    it.each(duplicates)(
      'createJoin in a run, with %s, ends the run with DuplicateKeyError after one attempt',
      async (_label, error) => {
        const { adapter, store } = failing(error);
        let attempts = 0;

        const outcome = await Promise.allSettled([
          new MongoTransactionAdapter(store.connection as never).run(
            async (tx) => {
              attempts += 1;
              await adapter.createJoin(NEW_JOIN, tx);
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
      'createJoin lets %s leave as the store threw it, in a run and outside one',
      async (_label, error) => {
        const outside = failing(error);
        const first = await Promise.allSettled([
          outside.adapter.createJoin(NEW_JOIN, null),
        ]);
        expect((first[0] as PromiseRejectedResult).reason).toBe(error);

        const inside = failing(error);
        const second = await Promise.allSettled([
          new MongoTransactionAdapter(inside.store.connection as never).run(
            async (tx) => {
              await inside.adapter.createJoin(NEW_JOIN, tx);
            },
          ),
        ]);
        expect((second[0] as PromiseRejectedResult).reason).toBe(error);
      },
    );

    it('is translated by createJoin only: every other write lets a duplicate code leave as it came', async () => {
      const error = Object.assign(new Error('E11000'), { code: 11000 });
      const { adapter } = failing(error);
      const writes: Array<() => Promise<unknown>> = [
        () => adapter.claimProgram(OFFER, BRAND, {}, null),
        () => adapter.holdCampaignRow(OFFER, null),
        () => adapter.touchLiveBrand(BRAND, null),
        () => adapter.releaseProgram(OFFER, BRAND, {}, null),
        () =>
          adapter.markJoinUndone(
            JOIN,
            { id: 'admin-1', label: 'ops@example.invalid' },
            FROZEN_AT,
            null,
          ),
        () => adapter.unclaimProgram(OFFER, BRAND, {}),
        () => adapter.discardJoin(JOIN),
        () => adapter.reclaimProgram(OFFER, BRAND, {}),
        () => adapter.reopenJoin(JOIN),
      ];

      const outcomes = await Promise.allSettled(writes.map((write) => write()));

      expect(outcomes.map((outcome) => outcome.status)).toEqual(
        writes.map(() => 'rejected'),
      );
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
        for (const c of JOIN_ADAPTER_CASES) {
          await c.run(adapterOn(FakeBrandJoinStore.working()), null);
          if (c.takesToken) {
            const inside = FakeBrandJoinStore.working();
            const insidePort = adapterOn(inside);
            await new MongoTransactionAdapter(inside.connection as never).run(
              async (tx) => {
                await c.run(insidePort, tx);
              },
            );
          }
        }
        // And on a store that is down: every method rejects without a word.
        const broken = adapterOn(FakeBrandJoinStore.broken());
        await Promise.allSettled(
          JOIN_ADAPTER_CASES.map((c) => c.run(broken, null)),
        );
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

  describe('a query that cannot even be built', () => {
    it.each([
      ['text that is not an id', 'not-an-id'],
      ['null (a stored record with no id)', null],
      ['undefined (a stored record with no id)', undefined],
      ['a number', 12345],
    ])(
      'rejects, and does not throw at once, for an id that is %s; no model is called',
      async (_label, given) => {
        const store = FakeBrandJoinStore.working();
        const port: BrandJoinPort = adapterOn(store);
        const bad = given as string;
        const started: Array<() => Promise<unknown>> = [
          () => port.joinById(bad),
          () => port.brandById(bad),
          () => port.programsOfBrand(bad),
          () => port.programById(bad),
          () => port.countRoutesToProgram(bad, OFFER, null),
          () => port.countRoutesToProgram(BRAND, bad, null),
          () => port.programState(bad, null),
          () => port.claimProgram(bad, BRAND, {}, null),
          () => port.claimProgram(OFFER, bad, {}, null),
          () => port.holdCampaignRow(bad, null),
          () => port.touchLiveBrand(bad, null),
          () => port.createJoin({ ...NEW_JOIN, program_id: bad }, null),
          () => port.createJoin({ ...NEW_JOIN, brand_id: bad }, null),
          () => port.releaseProgram(bad, BRAND, {}, null),
          () => port.releaseProgram(OFFER, bad, {}, null),
          () =>
            port.markJoinUndone(
              bad,
              { id: 'admin-1', label: 'ops@example.invalid' },
              FROZEN_AT,
              null,
            ),
          () => port.unclaimProgram(bad, BRAND, {}),
          () => port.unclaimProgram(OFFER, bad, {}),
          () => port.discardJoin(bad),
          () => port.reclaimProgram(bad, BRAND, {}),
          () => port.reclaimProgram(OFFER, bad, {}),
          () => port.reopenJoin(bad),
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
      },
    );

    it('rejects NoSQL injection payloads in joinByRequest and campaignRows before querying', async () => {
      const store = FakeBrandJoinStore.working();
      const port = adapterOn(store);

      await expect(port.joinByRequest({ $ne: null } as never)).rejects.toThrow(
        /not valid/,
      );
      await expect(
        port.campaignRows({ $ne: null } as never, 1001),
      ).rejects.toThrow(/not valid/);
      await expect(
        port.campaignRows('involve', { $gt: 0 } as never),
      ).rejects.toThrow(/not valid/);
      expect(store.calls).toEqual([]);
    });
  });
});
