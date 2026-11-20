import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';
import type { SubscriptionPlansPort } from './subscription-plans.port';
import { describeSubscriptionPlansPortContract } from './subscription-plans.port.contract';
import {
  BROKEN_PLANS_STORE_MESSAGE,
  brokenSubscriptionPlanModel,
  fakeSubscriptionPlansStores,
} from './testing/fake-subscription-plans-store';

/**
 * #6402 Part 22: the plans port's contract on the real adapter over an
 * in-memory store, so CI (which skips the replica-set spec) runs it too. The
 * store compares values as MongoDB does and casts nothing but the ids
 * `findById` casts (see the fake's header). The tests after the contract pin,
 * in CI, what the recordings pin on a real server: the exact call each method
 * sends (its arguments, options, chain and the run's session), that a query
 * that throws while it is built is a rejection, and that no method logs.
 */

const adapterOver = (model: unknown) =>
  new MongoSubscriptionPlansAdapter(model as never);

const stores = fakeSubscriptionPlansStores();

describeSubscriptionPlansPortContract('in-memory fake', () => ({
  port: () => adapterOver(stores.planModel),
  transactions: () => new MongoTransactionAdapter(stores.connection as never),
  reset: async () => {
    stores.clear();
  },
  insert: async (rows) => {
    stores.insert(rows);
  },
  storedPlan: async (hex) => stores.stored(hex),
  storedIds: async () => stores.storedIds(),
  idOf: (hex) => new Types.ObjectId(hex),
  hexOf: (id) => (id as Types.ObjectId).toHexString(),
  idAt: (n) => n.toString(16).padStart(24, '0'),
  brokenPort: () => adapterOver(brokenSubscriptionPlanModel()),
  isStoreDownError: (error) =>
    error instanceof Error && error.message === BROKEN_PLANS_STORE_MESSAGE,
}));

const HEX_1 = '6402220000000000000000a1';
const HEX_2 = '6402220000000000000000a2';
const SEEDED = new Date('2026-10-01T05:00:00.000Z');
const stored = (hex: string, fields: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(hex),
  name: 'Plus',
  description: 'Every perk',
  price: 790,
  currency: 'THB',
  billing_cycle: 'yearly',
  features: ['Perk A'],
  trial_days: 7,
  is_active: true,
  createdAt: SEEDED,
  updatedAt: SEEDED,
  __v: 0,
  ...fields,
});
const NEW_PLAN = {
  name: 'Basic',
  description: 'The first plan',
  price: 99,
  billing_cycle: 'monthly',
};

describe('MongoSubscriptionPlansAdapter over the fake store (#6402 Part 22)', () => {
  /** The session the run's token carries, seen from inside the run. */
  let runSession: unknown;
  const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
    new MongoTransactionAdapter(stores.connection as never).run(async (tx) => {
      runSession = mongoSessionOf(tx);
      return work(tx);
    });

  beforeEach(() => {
    stores.clear();
    runSession = undefined;
  });

  it('sends the calls the service always sent: method, arguments, options, chain and the run session', async () => {
    stores.insert([stored(HEX_1), stored(HEX_2)]);
    const port = adapterOver(stores.planModel);

    await port.listCheapestFirst();
    await inRun(async (tx) => {
      await port.findById(HEX_1, tx);
      await port.update(HEX_1, { name: 'Renamed', price: 1 }, tx);
      await port.deleteById(HEX_2, tx);
      await port.create(NEW_PLAN, tx);
    });
    await port.findById(HEX_1);

    expect(runSession).toBeDefined();
    expect(stores.calls).toStrictEqual([
      {
        method: 'find',
        target: [],
        sort: { price: 1 },
        lean: true,
        chain: ['sort', 'lean', 'exec'],
      },
      {
        method: 'findById',
        target: new Types.ObjectId(HEX_1),
        session: runSession,
        lean: true,
        chain: ['session', 'lean', 'exec'],
      },
      {
        method: 'findByIdAndUpdate',
        target: new Types.ObjectId(HEX_1),
        update: { $set: { name: 'Renamed', price: 1 } },
        options: { returnDocument: 'after', session: runSession },
        session: runSession,
        lean: true,
        chain: ['lean', 'exec'],
      },
      {
        method: 'deleteOne',
        target: { _id: new Types.ObjectId(HEX_2) },
        options: { session: runSession },
        session: runSession,
        chain: ['exec'],
      },
      {
        method: 'create',
        target: [NEW_PLAN],
        options: { session: runSession },
        session: runSession,
        chain: [],
      },
      {
        method: 'findById',
        target: new Types.ObjectId(HEX_1),
        lean: true,
        chain: ['lean', 'exec'],
      },
    ]);
    // Key order is what goes on the wire: `$set` keeps the patch's order, and
    // the options keep the service's.
    expect(Object.keys(stores.calls[2].update?.$set as object)).toEqual([
      'name',
      'price',
    ]);
    expect(Object.keys(stores.calls[2].options ?? {})).toEqual([
      'returnDocument',
      'session',
    ]);
  });

  it('hands the plan to create as the very object it was given, in a list of one', async () => {
    const port = adapterOver(stores.planModel);
    const plan = { ...NEW_PLAN };
    await inRun((tx) => port.create(plan, tx));
    const given = stores.calls[0].target as unknown[];
    expect(given).toHaveLength(1);
    expect(given[0]).toBe(plan);
  });

  it('answers 1 or 0 from the delete count the store gives', async () => {
    stores.insert([stored(HEX_1)]);
    const port = adapterOver(stores.planModel);
    await expect(inRun((tx) => port.deleteById(HEX_1, tx))).resolves.toBe(1);
    await expect(inRun((tx) => port.deleteById(HEX_1, tx))).resolves.toBe(0);
  });

  it('never finds a plan stored under its id as text, and never writes it', async () => {
    const asText = stored(HEX_1, { _id: HEX_1 });
    stores.insert([asText]);
    const port = adapterOver(stores.planModel);

    await expect(port.findById(HEX_1)).resolves.toBeNull();
    await expect(
      inRun((tx) => port.update(HEX_1, { price: 1 }, tx)),
    ).resolves.toBeNull();
    await expect(inRun((tx) => port.deleteById(HEX_1, tx))).resolves.toBe(0);
    await expect(port.listCheapestFirst()).resolves.toStrictEqual([asText]);
  });

  describe('a query that throws while it is built is a rejection with that error', () => {
    const calls: Array<
      [
        string,
        string,
        (port: SubscriptionPlansPort, tx: TransactionToken) => Promise<unknown>,
      ]
    > = [
      ['listCheapestFirst', 'find', (port) => port.listCheapestFirst()],
      ['findById', 'findById', (port) => port.findById(HEX_1)],
      ['findById in a run', 'findById', (port, tx) => port.findById(HEX_1, tx)],
      [
        'update',
        'findByIdAndUpdate',
        (port, tx) => port.update(HEX_1, { price: 1 }, tx),
      ],
      ['deleteById', 'deleteOne', (port, tx) => port.deleteById(HEX_1, tx)],
      ['create', 'create', (port, tx) => port.create(NEW_PLAN, tx)],
    ];
    it.each(calls)('%s', async (_name, method, call) => {
      const built = new Error(`${method} could not be built`);
      const port = adapterOver({
        [method]: () => {
          throw built;
        },
      });
      // A live token from a real run over the fake store, so the call reaches
      // the model before anything else can throw.
      await inRun(async (tx) => {
        let returned: Promise<unknown> | undefined;
        expect(() => {
          returned = call(port, tx);
        }).not.toThrow();
        await expect(returned).rejects.toBe(built);
      });
    });
  });

  it('no method logs, whether it answers or fails', async () => {
    const capture = captureEveryLog();
    try {
      stores.insert([stored(HEX_1), stored(HEX_2)]);
      const port = adapterOver(stores.planModel);
      await port.listCheapestFirst();
      await port.findById(HEX_1);
      await inRun(async (tx) => {
        await port.findById(HEX_1, tx);
        await port.update(HEX_1, { price: 2 }, tx);
        await port.deleteById(HEX_2, tx);
        await port.create(NEW_PLAN, tx);
      });
      const broken = adapterOver(brokenSubscriptionPlanModel());
      for (const call of [
        () => broken.listCheapestFirst(),
        () => broken.findById(HEX_1),
        () => inRun((tx) => broken.findById(HEX_1, tx)),
        () => inRun((tx) => broken.update(HEX_1, { price: 1 }, tx)),
        () => inRun((tx) => broken.deleteById(HEX_1, tx)),
        () => inRun((tx) => broken.create(NEW_PLAN, tx)),
      ]) {
        await expect(call()).rejects.toThrow(BROKEN_PLANS_STORE_MESSAGE);
      }
    } finally {
      capture.restore();
    }
    expect(capture.dump()).toBe('');
  });

  describe('the fake itself can fail', () => {
    it('refuses a filter, an option or an operator the adapter never sends', async () => {
      const model = stores.planModel as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      expect(() => model.find({ is_active: true })).toThrow(/no filter/);
      expect(() =>
        model.findByIdAndUpdate(
          HEX_1,
          { $inc: { price: 1 } },
          { returnDocument: 'after' },
        ),
      ).toThrow(/only \$set/);
      expect(() =>
        model.findByIdAndUpdate(
          HEX_1,
          { $set: { price: 1 } },
          { returnDocument: 'after', upsert: true },
        ),
      ).toThrow(/no option "upsert"/);
      expect(() =>
        model.findByIdAndUpdate(HEX_1, { $set: { price: 1 } }, {}),
      ).toThrow(/only the row after/);
      expect(() => model.deleteOne({ name: 'Plus' })).toThrow(/by _id only/);
      await expect(model.create({ ...NEW_PLAN })).rejects.toThrow(
        /from a list only/,
      );
    });

    it('answers a document, not a row, to a read that never asked for lean', async () => {
      stores.insert([stored(HEX_1)]);
      const model = stores.planModel as {
        findById: (id: unknown) => { exec: () => Promise<unknown> };
      };
      const doc = (await model.findById(HEX_1).exec()) as {
        toObject?: unknown;
      };
      expect(typeof doc.toObject).toBe('function');
    });
  });
});
