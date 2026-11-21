import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoSubscriptionsAdapter } from './subscriptions.mongo.adapter';
import {
  SubscriptionJoins,
  type SubscriptionsPort,
} from './subscriptions.port';
import {
  describeSubscriptionsPortContract,
  describeSubscriptionsTextReferenceCases,
} from './subscriptions.port.contract';
import {
  BROKEN_SUBSCRIPTIONS_STORE_MESSAGE,
  brokenSubscriptionModel,
  fakeSubscriptionsStores,
} from './testing/fake-subscriptions-store';

/**
 * #6402 Part 22b: the subscriptions port's contract on the real adapter over
 * an in-memory store, so CI (which skips the replica-set spec) runs it too.
 * The store compares values as MongoDB does (see the fake's header). The
 * tests after the contract pin, in CI, what the MongoDB spec's exact wire
 * comparison pins on a real server: the exact call each method sends (its
 * pipeline or filter in key order, and its chain with every argument), that
 * each read is sent when its method is called, that a read whose query throws
 * while it is built throws at once, how an action sets and saves its fields,
 * and that no method logs.
 */

const adapterOver = (model: unknown) =>
  new MongoSubscriptionsAdapter(model as never);

const stores = fakeSubscriptionsStores();

const harness = () => ({
  port: () => adapterOver(stores.subscriptionModel),
  reset: async () => {
    stores.clear();
  },
  insert: async (rows: Parameters<typeof stores.insert>[0]) => {
    stores.insert(rows);
  },
  stored: async (hex: string) => stores.stored(hex),
  writeOutside: async (hex: string, fields: Record<string, unknown>) => {
    stores.writeOutside(hex, fields);
  },
  deleteOutside: async (hex: string) => {
    stores.deleteOutside(hex);
  },
  idOf: (hex: string) => new Types.ObjectId(hex),
  hexOf: (id: unknown) => (id as Types.ObjectId).toHexString(),
  idAt: (n: number) => n.toString(16).padStart(24, '0'),
  brokenPort: () => adapterOver(brokenSubscriptionModel()),
  isStoreDownError: (error: unknown) =>
    error instanceof Error &&
    error.message === BROKEN_SUBSCRIPTIONS_STORE_MESSAGE,
});

describeSubscriptionsPortContract('in-memory fake', harness);
describeSubscriptionsTextReferenceCases('in-memory fake', harness);

const SUB = '6402220b00000000000000a1';
const PLAN = '6402220b00000000000000c1';
const MEMBER_1 = '6402220b00000000000000e1';
const MEMBER_2 = '6402220b00000000000000e2';
const oid = (hex: string) => new Types.ObjectId(hex);
const stored = (fields: Record<string, unknown> = {}) => ({
  _id: oid(SUB),
  user_id: oid(MEMBER_1),
  plan_id: oid(PLAN),
  status: 'active',
  current_period_start: new Date('2026-10-01T05:00:00.000Z'),
  current_period_end: new Date('2026-11-01T05:00:00.000Z'),
  paused_at: null,
  cancelled_at: null,
  createdAt: new Date('2026-10-01T05:00:00.000Z'),
  updatedAt: new Date('2026-10-01T05:00:00.000Z'),
  __v: 0,
  ...fields,
});
const EVERY = {
  status: 'paused',
  planId: PLAN,
  memberIds: [MEMBER_2, MEMBER_1],
};
/** The filter main built for EVERY, as JSON text in its key order. */
const EVERY_FILTER = `{"status":"paused","plan_id":"${PLAN}","user_id":{"$in":["${MEMBER_2}","${MEMBER_2}","${MEMBER_1}","${MEMBER_1}"]}}`;
const JOINS = SubscriptionJoins.none()
  .populate('user_id', 'email username')
  .populate('plan_id', 'name price currency billing_cycle');

describe('MongoSubscriptionsAdapter over the fake store (#6402 Part 22b)', () => {
  beforeEach(() => {
    stores.clear();
  });

  it('sends the calls the service always sent: pipeline or filter in key order, and the chain with its arguments', async () => {
    const port = adapterOver(stores.subscriptionModel);

    await port.countByStatus(EVERY);
    await port.planRevenue(EVERY);
    await port.countByPlan(EVERY);
    await port.holders(EVERY);
    await port.listNewestFirst(EVERY, { skip: 40, limit: 20 }, JOINS);
    await port.count(EVERY);
    await port.findById(
      SUB,
      SubscriptionJoins.none()
        .populate('user_id', 'email username market')
        .populate('plan_id', 'name description price'),
    );

    expect(
      stores.calls.map(({ method, text, chain }) => ({ method, text, chain })),
    ).toStrictEqual([
      {
        method: 'aggregate',
        text: `[{"$match":${EVERY_FILTER}},{"$group":{"_id":"$status","count":{"$sum":1}}}]`,
        chain: [['exec']],
      },
      {
        method: 'aggregate',
        text: `[{"$match":${EVERY_FILTER}},{"$lookup":{"from":"subscriptionplans","localField":"plan_id","foreignField":"_id","as":"plan"}},{"$unwind":{"path":"$plan","preserveNullAndEmptyArrays":true}},{"$group":{"_id":null,"total_revenue":{"$sum":"$plan.price"}}}]`,
        chain: [['exec']],
      },
      {
        method: 'aggregate',
        text: `[{"$match":${EVERY_FILTER}},{"$group":{"_id":"$plan_id","count":{"$sum":1}}}]`,
        chain: [['exec']],
      },
      {
        method: 'aggregate',
        text: `[{"$match":${EVERY_FILTER}},{"$group":{"_id":"$user_id"}}]`,
        chain: [['exec']],
      },
      {
        method: 'find',
        text: EVERY_FILTER,
        chain: [
          ['populate', 'user_id', 'email username'],
          ['populate', 'plan_id', 'name price currency billing_cycle'],
          ['sort', { createdAt: -1 }],
          ['skip', 40],
          ['limit', 20],
          ['lean'],
          ['exec'],
        ],
      },
      { method: 'countDocuments', text: EVERY_FILTER, chain: [['exec']] },
      {
        method: 'findById',
        text: `"${SUB}"`,
        chain: [
          ['populate', 'user_id', 'email username market'],
          ['populate', 'plan_id', 'name description price'],
          ['lean'],
          ['exec'],
        ],
      },
    ]);
    // Each member's two stored forms: the ObjectId, then its text.
    const memberIn = (stores.calls[5].target as { user_id: { $in: unknown[] } })
      .user_id.$in;
    expect(memberIn).toStrictEqual([
      oid(MEMBER_2),
      MEMBER_2,
      oid(MEMBER_1),
      MEMBER_1,
    ]);
    expect(stores.calls[5].target).toEqual(
      expect.objectContaining({ plan_id: oid(PLAN) }),
    );
    expect(stores.calls[6].target).toStrictEqual(oid(SUB));
  });

  it('sends no $match for no criteria, and the clauses given in the order status, plan, members', async () => {
    const port = adapterOver(stores.subscriptionModel);

    await port.countByStatus({});
    await port.holders({});
    await port.countByStatus({ memberIds: [] });
    await port.planRevenue({ status: 'active' });
    await port.holders({ memberIds: [MEMBER_1], status: 'active' });
    await port.count({ memberIds: [MEMBER_1], planId: PLAN });
    await port.listNewestFirst(
      {},
      { skip: 0, limit: 1 },
      SubscriptionJoins.none(),
    );

    expect(stores.calls.map((call) => call.text)).toStrictEqual([
      '[{"$group":{"_id":"$status","count":{"$sum":1}}}]',
      '[{"$group":{"_id":"$user_id"}}]',
      '[{"$match":{"user_id":{"$in":[]}}},{"$group":{"_id":"$status","count":{"$sum":1}}}]',
      '[{"$match":{"status":"active"}},{"$lookup":{"from":"subscriptionplans","localField":"plan_id","foreignField":"_id","as":"plan"}},{"$unwind":{"path":"$plan","preserveNullAndEmptyArrays":true}},{"$group":{"_id":null,"total_revenue":{"$sum":"$plan.price"}}}]',
      `[{"$match":{"status":"active","user_id":{"$in":["${MEMBER_1}","${MEMBER_1}"]}}},{"$group":{"_id":"$user_id"}}]`,
      `{"plan_id":"${PLAN}","user_id":{"$in":["${MEMBER_1}","${MEMBER_1}"]}}`,
      '{}',
    ]);
    expect(stores.calls[6].chain).toStrictEqual([
      ['sort', { createdAt: -1 }],
      ['skip', 0],
      ['limit', 1],
      ['lean'],
      ['exec'],
    ]);
  });

  it('an action reads the document, sets the fields in their order by assignment, saves once and answers its toObject', async () => {
    stores.insert({ subscriptions: [stored()] });
    const port = adapterOver(stores.subscriptionModel);
    const at = new Date('2026-11-21T05:00:00.000Z');

    const changed = await port.change(SUB, async () => ({
      cancelled_at: at,
      status: 'cancelled',
    }));

    expect(
      stores.calls.map(({ method, text, chain }) => ({ method, text, chain })),
    ).toStrictEqual([
      { method: 'findById', text: `"${SUB}"`, chain: [['exec']] },
    ]);
    expect(stores.saves).toHaveLength(1);
    expect(Object.keys(stores.saves[0] ?? {})).toEqual([
      'cancelled_at',
      'status',
      'updatedAt',
    ]);
    expect(changed).toStrictEqual({
      ...stored(),
      status: 'cancelled',
      cancelled_at: at,
      updatedAt: stores.saves[0]?.updatedAt,
    });
  });

  it('an action hands decide the row before any field is set, and saves nothing when decide refuses', async () => {
    stores.insert({ subscriptions: [stored({ status: 'paused' })] });
    const port = adapterOver(stores.subscriptionModel);
    const refused = new Error('refused');
    const seen: unknown[] = [];

    await expect(
      port.change(SUB, async (row) => {
        seen.push(row.status);
        throw refused;
      }),
    ).rejects.toBe(refused);

    expect(seen).toEqual(['paused']);
    expect(stores.saves).toEqual([]);
  });

  describe('each read is sent when its method is called, before it is awaited', () => {
    const reads: Array<
      [string, (port: SubscriptionsPort) => Promise<unknown>]
    > = [
      ['countByStatus', (port) => port.countByStatus({})],
      ['planRevenue', (port) => port.planRevenue({})],
      ['countByPlan', (port) => port.countByPlan({})],
      ['holders', (port) => port.holders({})],
      [
        'listNewestFirst',
        (port) =>
          port.listNewestFirst(
            {},
            { skip: 0, limit: 1 },
            SubscriptionJoins.none(),
          ),
      ],
      ['count', (port) => port.count({})],
      ['findById', (port) => port.findById(SUB, SubscriptionJoins.none())],
    ];
    it.each(reads)('%s', async (_name, read) => {
      const port = adapterOver(stores.subscriptionModel);
      const pending = read(port);
      expect(stores.calls).toHaveLength(1);
      const { chain } = stores.calls[0];
      expect(chain[chain.length - 1]).toEqual(['exec']);
      await pending;
    });
  });

  describe('a read whose query throws while it is built throws at once, so a Promise.all list stops there', () => {
    const calls: Array<
      [string, string, (port: SubscriptionsPort) => Promise<unknown>]
    > = [
      ['countByStatus', 'aggregate', (port) => port.countByStatus({})],
      ['planRevenue', 'aggregate', (port) => port.planRevenue({})],
      ['countByPlan', 'aggregate', (port) => port.countByPlan({})],
      ['holders', 'aggregate', (port) => port.holders({})],
      [
        'listNewestFirst',
        'find',
        (port) =>
          port.listNewestFirst(
            {},
            { skip: 0, limit: 1 },
            SubscriptionJoins.none(),
          ),
      ],
      ['count', 'countDocuments', (port) => port.count({})],
      [
        'findById',
        'findById',
        (port) => port.findById(SUB, SubscriptionJoins.none()),
      ],
    ];
    it.each(calls)('%s', (_name, method, call) => {
      const built = new Error(`${method} could not be built`);
      const port = adapterOver({
        [method]: () => {
          throw built;
        },
      });
      expect(() => call(port)).toThrow(built);
    });

    it('change: the read is a rejection with that error', async () => {
      const built = new Error('findById could not be built');
      const port = adapterOver({
        findById: () => {
          throw built;
        },
      });
      const decide = jest.fn();
      let returned: Promise<unknown> | undefined;
      expect(() => {
        returned = port.change(SUB, decide);
      }).not.toThrow();
      await expect(returned).rejects.toBe(built);
      expect(decide).not.toHaveBeenCalled();
    });
  });

  it('no method logs, whether it answers or fails', async () => {
    const capture = captureEveryLog();
    try {
      stores.insert({ subscriptions: [stored()] });
      const port = adapterOver(stores.subscriptionModel);
      await port.countByStatus({});
      await port.planRevenue({});
      await port.countByPlan({});
      await port.holders({});
      await port.listNewestFirst({}, { skip: 0, limit: 5 }, JOINS);
      await port.count({});
      await port.findById(SUB, JOINS);
      await port.change(SUB, async () => ({ status: 'paused' }));
      const broken = adapterOver(brokenSubscriptionModel());
      for (const call of [
        () => broken.countByStatus({}),
        () => broken.planRevenue({}),
        () => broken.countByPlan({}),
        () => broken.holders({}),
        () => broken.listNewestFirst({}, { skip: 0, limit: 5 }, JOINS),
        () => broken.count({}),
        () => broken.findById(SUB, JOINS),
        () => broken.change(SUB, async () => ({ status: 'paused' })),
      ]) {
        await expect(call()).rejects.toThrow(
          BROKEN_SUBSCRIPTIONS_STORE_MESSAGE,
        );
      }
    } finally {
      capture.restore();
    }
    expect(capture.dump()).toBe('');
  });

  describe('the fake itself can fail', () => {
    const model = () =>
      stores.subscriptionModel as Record<
        string,
        (...args: unknown[]) => Record<string, (...args: unknown[]) => unknown>
      >;

    it('refuses a stage, an accumulator, a lookup or a sort it cannot answer as MongoDB would', async () => {
      await expect(
        model()
          .aggregate([{ $sort: { status: 1 } }])
          .exec(),
      ).rejects.toThrow(/reads no stage \$sort/);
      await expect(
        model()
          .aggregate([{ $group: { _id: '$status', n: { $max: 1 } } }])
          .exec(),
      ).rejects.toThrow(/reads no accumulator/);
      await expect(
        model()
          .aggregate([
            {
              $lookup: {
                from: 'users',
                localField: 'user_id',
                foreignField: '_id',
                as: 'member',
                pipeline: [],
              },
            },
          ])
          .exec(),
      ).rejects.toThrow(/reads no lookup/);
      const query = model().find({});
      query.sort({ createdAt: -1, _id: 1 });
      query.lean();
      await expect(query.exec()).rejects.toThrow(/reads no sort/);
    });

    it('answers documents, not plain rows, to a read that never asked for lean, and refuses an id that is not an ObjectId', async () => {
      stores.insert({ subscriptions: [stored()] });
      const doc = (await model().findById(oid(SUB)).exec()) as object;
      const [listed] = (await model().find({}).exec()) as object[];
      for (const read of [doc, listed]) {
        expect(Object.getPrototypeOf(read)).not.toBe(Object.prototype);
        expect(typeof (read as { toObject?: unknown }).toObject).toBe(
          'function',
        );
        expect(typeof (read as { save?: unknown }).save).toBe('function');
      }
      expect(() => model().findById(SUB)).toThrow(/reads no id that is not/);
    });
  });
});
