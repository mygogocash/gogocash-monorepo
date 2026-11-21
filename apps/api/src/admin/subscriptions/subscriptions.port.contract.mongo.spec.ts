import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { mongoFilter } from 'src/common/mongo-query';
import {
  type LoggedCommand,
  transactionCommandLog,
} from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from './schemas/subscription-plan.schema';
import {
  Subscription,
  SubscriptionSchema,
} from './schemas/subscription.schema';
import { MongoSubscriptionsAdapter } from './subscriptions.mongo.adapter';
import {
  type SubscriptionChange,
  type SubscriptionCriteria,
  SubscriptionJoins,
} from './subscriptions.port';
import {
  describeSubscriptionsPortContract,
  describeSubscriptionsTextReferenceCases,
} from './subscriptions.port.contract';

/**
 * #6402 Part 22b: the subscriptions port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`subscriptions`, `users`,
 * `subscriptionplans`), with the subscription indexes built, and the User and
 * SubscriptionPlan models registered on the connection, so the joins and the
 * revenue lookup reach them as the service's did. The broken store is a view
 * over the subscriptions, which fails every read.
 *
 * The MongoDB-only cases below pin what the store-neutral contract cannot: the
 * BSON types a row keeps (the routes answer them), what an action's save does
 * on its own (the schema default a stored row lacks, the schema's checks of
 * the whole row), and that every method sends, byte for byte, the command the
 * service sent before the move, compared as text in sent key order.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

describeLocalMongo(
  'MongoSubscriptionsAdapter on a real MongoDB (#6402 Part 22b)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_subscriptions_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let subscriptions: Model<Subscription>;
    let brokenSubscriptions: Model<Subscription>;
    /** The codes the failing view raises, sampled from each kind of read. */
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      subscriptions = connection.model(Subscription.name, SubscriptionSchema);
      const plans = connection.model(
        SubscriptionPlan.name,
        SubscriptionPlanSchema,
      );
      const users = connection.model(User.name, UserSchema);
      for (const model of [subscriptions, plans, users] as Model<unknown>[]) {
        await model.createCollection();
      }
      await subscriptions.createIndexes();
      await createFailingView(
        connection,
        subscriptions.collection.name,
        `${subscriptions.collection.name}_failing`,
      );
      brokenSubscriptions = connection.model(
        `${Subscription.name}Failing`,
        SubscriptionSchema,
        `${subscriptions.collection.name}_failing`,
      ) as unknown as Model<Subscription>;
      await subscriptions.collection.insertOne({
        _id: oid(1),
        status: 'active',
      });
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      await sample(() =>
        brokenSubscriptions.aggregate([{ $match: {} }]).exec(),
      );
      await sample(() => brokenSubscriptions.find().lean().exec());
      await sample(() => brokenSubscriptions.countDocuments({}).exec());
      await sample(() => brokenSubscriptions.findById(oid(1)).exec());
      await subscriptions.deleteMany({});
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoSubscriptionsAdapter(subscriptions);
    const collection = (name: string) => connection.collection(name);
    const reset = async () => {
      for (const name of ['subscriptions', 'users', 'subscriptionplans']) {
        await collection(name).deleteMany({});
      }
    };
    const insert = async (rows: {
      subscriptions?: Row[];
      members?: Row[];
      plans?: Row[];
    }) => {
      const put = async (name: string, list?: Row[]) => {
        if (list && list.length > 0) await collection(name).insertMany(list);
      };
      await put('subscriptions', rows.subscriptions);
      await put('users', rows.members);
      await put('subscriptionplans', rows.plans);
    };
    const harness = () => ({
      port: adapter,
      reset,
      insert,
      stored: async (hex: string) =>
        collection('subscriptions').findOne({ _id: new Types.ObjectId(hex) }),
      writeOutside: async (hex: string, fields: Row) => {
        await collection('subscriptions').updateOne(
          { _id: new Types.ObjectId(hex) },
          { $set: fields },
        );
      },
      deleteOutside: async (hex: string) => {
        await collection('subscriptions').deleteOne({
          _id: new Types.ObjectId(hex),
        });
      },
      idOf: (hex: string) => new Types.ObjectId(hex),
      hexOf: (id: unknown) => (id as Types.ObjectId).toHexString(),
      idAt,
      brokenPort: () => new MongoSubscriptionsAdapter(brokenSubscriptions),
      isStoreDownError: (error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeSubscriptionsPortContract('MongoDB', harness);
    describeSubscriptionsTextReferenceCases('MongoDB', harness);

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const member = (n: number): Row => ({
        _id: oid(0xa100 + n),
        email: `member.${n}@example.invalid`,
        username: `member_${n}`,
        market: 'TH',
      });
      const plan = (n: number): Row => ({
        _id: oid(0xc100 + n),
        name: `Plan ${n}`,
        description: `Plan ${n} perks`,
        price: 100 * n,
        currency: 'THB',
        billing_cycle: 'monthly',
        features: ['Perk'],
      });
      const seeded = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x5b00 + n),
        user_id: oid(0xa101),
        plan_id: oid(0xc101),
        status: 'active',
        current_period_start: new Date('2026-10-01T05:00:00.000Z'),
        current_period_end: new Date('2026-11-01T05:00:00.000Z'),
        paused_at: null,
        cancelled_at: null,
        createdAt: new Date(Date.UTC(2026, 9, 2, 6, n)),
        updatedAt: new Date('2026-10-01T05:00:00.000Z'),
        __v: 0,
        ...fields,
      });
      const world = async (rows: Row[]) =>
        insert({
          subscriptions: rows,
          members: [1, 2, 3].map(member),
          plans: [1, 2].map(plan),
        });
      const withoutField = (row: Row, field: string): Row => {
        const copy = { ...row };
        delete copy[field];
        return copy;
      };

      it("uses the subscription model's own collection, with its _id and user_id indexes", async () => {
        expect(subscriptions.collection.name).toBe('subscriptions');
        const indexes = await subscriptions.collection.indexes();
        expect(indexes.map((index) => index.key)).toEqual([
          { _id: 1 },
          { user_id: 1 },
        ]);
      });

      it('keeps the BSON types the store answers: ids stay ObjectIds and dates stay dates', async () => {
        await world([seeded(1)]);
        const joins = SubscriptionJoins.none()
          .populate('user_id', 'email')
          .populate('plan_id', 'name');

        const [listed] = await adapter().listNewestFirst(
          {},
          { skip: 0, limit: 5 },
          joins,
        );
        const found = await adapter().findById(idAt(0x5b01), joins);
        const changed = await adapter().change(idAt(0x5b01), async () => ({
          status: 'paused',
          paused_at: new Date(),
        }));
        const [holder] = await adapter().holders({});

        for (const row of [listed, found]) {
          expect(row?._id).toBeInstanceOf(Types.ObjectId);
          expect((row?.user_id as Row | undefined)?._id).toBeInstanceOf(
            Types.ObjectId,
          );
          expect((row?.plan_id as Row | undefined)?._id).toBeInstanceOf(
            Types.ObjectId,
          );
          expect(row?.createdAt).toBeInstanceOf(Date);
        }
        expect(changed?._id).toBeInstanceOf(Types.ObjectId);
        expect(changed?.user_id).toBeInstanceOf(Types.ObjectId);
        expect(changed?.paused_at).toBeInstanceOf(Date);
        expect(holder._id).toBeInstanceOf(Types.ObjectId);
      });

      it("an action on a row that stores no status hands decide the schema's 'active' and writes it with the change", async () => {
        await world([withoutField(seeded(1), 'status')]);
        let seen: unknown;

        await adapter().change(idAt(0x5b01), async (row) => {
          seen = row.status;
          return { current_period_end: new Date('2026-12-01T05:00:00.000Z') };
        });

        expect(seen).toBe('active');
        expect(
          await collection('subscriptions').findOne({ _id: oid(0x5b01) }),
        ).toEqual(expect.objectContaining({ status: 'active' }));
      });

      it("refuses an action on a row the schema's checks refuse, writes nothing and still read it first", async () => {
        const broken = withoutField(seeded(1), 'current_period_start');
        await world([broken]);
        const decide = jest.fn(async () => ({ status: 'paused' }));

        await expect(adapter().change(idAt(0x5b01), decide)).rejects.toThrow(
          /Subscription validation failed: current_period_start/,
        );

        expect(decide).toHaveBeenCalledTimes(1);
        expect(
          await collection('subscriptions').findOne({ _id: oid(0x5b01) }),
        ).toStrictEqual(broken);
      });

      describe('sends, method by method, the command the service sent before the move', () => {
        const FROZEN = new Date('2026-11-21T05:00:00.000Z');
        beforeEach(() => {
          jest.useFakeTimers({
            now: FROZEN,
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

        /** Main's two stored forms of a member (`storedForms`). */
        const forms = (...n: number[]) =>
          n.flatMap((k) => [oid(0xa100 + k), oid(0xa100 + k).toHexString()]);
        const memberIds = (...n: number[]) =>
          n.map((k) => oid(0xa100 + k).toHexString());

        /** Group rows in the order of their keys: a `$group` promises none. */
        const groups = (answer: unknown): unknown =>
          Array.isArray(answer) &&
          answer.every(
            (row) => row !== null && typeof row === 'object' && '_id' in row,
          ) &&
          answer.every((row) => Object.keys(row as Row).length <= 2)
            ? [...(answer as Row[])].sort((a, b) =>
                `${typeof a._id} ${String(a._id)}`.localeCompare(
                  `${typeof b._id} ${String(b._id)}`,
                ),
              )
            : answer;

        /**
         * The commands and the answer of `run`, from the same stored rows. The
         * reads of one `Promise.all` and the joins of one read go out
         * together, so `inAnyOrder` compares those commands as a set; every
         * other comparison keeps their order. A count by group answers its
         * groups in no promised order, so they are compared by key.
         */
        async function wire(
          rows: Row[],
          run: () => Promise<unknown>,
          inAnyOrder = false,
        ): Promise<{ commands: string[]; answer: unknown; error?: string }> {
          await reset();
          await world(rows);
          const log = transactionCommandLog(() => connection);
          log.begin();
          let answer: unknown;
          let error: string | undefined;
          try {
            const answered = await run();
            answer = Array.isArray(answered) ? answered.map(groups) : answered;
            answer = groups(answer);
          } catch (thrown) {
            error = `${(thrown as Error).name}: ${(thrown as Error).message}`;
          }
          const commands = (log.end() as LoggedCommand[]).map((entry) =>
            'collection' in entry
              ? `${entry.op} ${entry.collection} ${entry.transaction} ${entry.command}`
              : entry.op,
          );
          return {
            commands: inAnyOrder ? commands.sort() : commands,
            answer,
            ...(error === undefined ? {} : { error }),
          };
        }
        const rows = [
          seeded(1),
          seeded(2, { user_id: oid(0xa102).toHexString(), status: 'paused' }),
          seeded(3, { user_id: oid(0xa103), plan_id: oid(0xc102) }),
          seeded(4, { plan_id: oid(0xc101).toHexString() }),
          seeded(5, { status: 'cancelled', user_id: oid(0xa102) }),
        ];

        // Main's calls, copied from `subscriptions.service.ts` at origin/main
        // 9ed37f7b4c (#6402 Part 22a): getStats, getPlans, holdersWhere,
        // getSubscriptions, getDetail and performAction.
        const main = {
          statusCounts: (scope: Row | null) =>
            subscriptions
              .aggregate([
                ...(scope ? [{ $match: scope }] : []),
                { $group: { _id: '$status', count: { $sum: 1 } } },
              ])
              .exec(),
          revenue: (scope: Row | null) =>
            subscriptions
              .aggregate([
                { $match: { status: 'active', ...scope } },
                {
                  $lookup: {
                    from: 'subscriptionplans',
                    localField: 'plan_id',
                    foreignField: '_id',
                    as: 'plan',
                  },
                },
                {
                  $unwind: { path: '$plan', preserveNullAndEmptyArrays: true },
                },
                {
                  $group: {
                    _id: null,
                    total_revenue: { $sum: '$plan.price' },
                  },
                },
              ])
              .exec(),
          perPlan: (scope: Row | null) =>
            subscriptions
              .aggregate([
                { $match: { status: 'active', ...scope } },
                { $group: { _id: '$plan_id', count: { $sum: 1 } } },
              ])
              .exec(),
          holders: (filter: Row) =>
            subscriptions
              .aggregate([
                ...(Object.keys(filter).length > 0
                  ? [{ $match: mongoFilter(filter) }]
                  : []),
                { $group: { _id: '$user_id' } },
              ])
              .exec(),
          list: (filter: Row, skip: number, limit: number) =>
            subscriptions
              .find(mongoFilter(filter))
              .populate('user_id', 'email username')
              .populate('plan_id', 'name price currency billing_cycle')
              .sort({ createdAt: -1 })
              .skip(skip)
              .limit(limit)
              .lean()
              .exec(),
          count: (filter: Row) =>
            subscriptions.countDocuments(mongoFilter(filter)).exec(),
          detail: (id: Types.ObjectId) =>
            subscriptions
              .findById(id)
              .populate('user_id', 'email username market')
              .populate(
                'plan_id',
                'name description price currency billing_cycle features',
              )
              .lean()
              .exec(),
          action: async (
            id: Types.ObjectId,
            apply: (subscription: Record<string, unknown>) => void,
          ) => {
            const subscription = await subscriptions.findById(id).exec();
            if (!subscription) return null;
            apply(subscription as unknown as Record<string, unknown>);
            await subscription.save();
            return subscription.toObject();
          },
        };
        const listJoins = SubscriptionJoins.none()
          .populate('user_id', 'email username')
          .populate('plan_id', 'name price currency billing_cycle');
        const detailJoins = SubscriptionJoins.none()
          .populate('user_id', 'email username market')
          .populate(
            'plan_id',
            'name description price currency billing_cycle features',
          );

        it.each([
          ['head office', null, {}],
          [
            'a member list',
            { user_id: { $in: forms(2, 1) } },
            { memberIds: memberIds(2, 1) },
          ],
          ['an empty member list', { user_id: { $in: [] } }, { memberIds: [] }],
        ] as Array<[string, Row | null, SubscriptionCriteria]>)(
          'the stats, for %s: the status counts and the revenue',
          async (_label, scope, members) => {
            const before = await wire(
              rows,
              () =>
                Promise.all([main.statusCounts(scope), main.revenue(scope)]),
              true,
            );
            const after = await wire(
              rows,
              () =>
                Promise.all([
                  adapter().countByStatus({ ...members }),
                  adapter().planRevenue({ status: 'active', ...members }),
                ]),
              true,
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(2);
          },
        );

        it.each([
          ['head office', null, {}],
          [
            'a member list',
            { user_id: { $in: forms(1, 3) } },
            { memberIds: memberIds(1, 3) },
          ],
        ] as Array<[string, Row | null, SubscriptionCriteria]>)(
          'the per-plan count, for %s',
          async (_label, scope, members) => {
            const before = await wire(rows, () => main.perPlan(scope));
            const after = await wire(rows, () =>
              adapter().countByPlan({ status: 'active', ...members }),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(1);
          },
        );

        it.each([
          ['every subscription', {}, {}],
          ['the active ones', { status: 'active' }, { status: 'active' }],
          [
            'a list filter',
            {
              status: 'paused',
              plan_id: oid(0xc101),
              user_id: { $in: forms(2) },
            },
            { status: 'paused', planId: idAt(0xc101), memberIds: memberIds(2) },
          ],
        ] as Array<[string, Row, SubscriptionCriteria]>)(
          'the holders read, for %s',
          async (_label, filter, criteria) => {
            const before = await wire(rows, () => main.holders(filter));
            const after = await wire(rows, () => adapter().holders(criteria));
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(1);
          },
        );

        it.each([
          ['every subscription, page 1', {}, {}, 0, 20],
          ['page 2 of 2', {}, {}, 2, 2],
          [
            'a status, a plan and a member list',
            {
              status: 'active',
              plan_id: oid(0xc101),
              user_id: { $in: forms(1, 2, 3) },
            },
            {
              status: 'active',
              planId: idAt(0xc101),
              memberIds: memberIds(1, 2, 3),
            },
            0,
            100,
          ],
        ] as Array<[string, Row, SubscriptionCriteria, number, number]>)(
          'the list and its count, for %s',
          async (_label, filter, criteria, skip, limit) => {
            const before = await wire(
              rows,
              () =>
                Promise.all([
                  main.list(filter, skip, limit),
                  main.count(filter),
                ]),
              true,
            );
            const after = await wire(
              rows,
              () =>
                Promise.all([
                  adapter().listNewestFirst(
                    criteria,
                    { skip, limit },
                    listJoins,
                  ),
                  adapter().count(criteria),
                ]),
              true,
            );
            expect(after).toStrictEqual(before);
            expect(after.commands.length).toBeGreaterThanOrEqual(3);
          },
        );

        it.each([
          ['a subscription with its member and plan', 0x5b01],
          ['one that keeps its member as text', 0x5b02],
          ['an unknown id', 0x5b09],
        ])('the detail: %s', async (_label, n) => {
          const before = await wire(rows, () => main.detail(oid(n)), true);
          const after = await wire(
            rows,
            () => adapter().findById(idAt(n), detailJoins),
            true,
          );
          expect(after).toStrictEqual(before);
        });

        const actions: Array<
          [
            string,
            Row[],
            (subscription: Record<string, unknown>) => void,
            () => SubscriptionChange,
          ]
        > = [
          [
            'cancel',
            [seeded(1)],
            (s) => {
              s.status = 'cancelled';
              s.cancelled_at = new Date();
            },
            () => ({ status: 'cancelled', cancelled_at: new Date() }),
          ],
          [
            'pause',
            [seeded(1)],
            (s) => {
              s.status = 'paused';
              s.paused_at = new Date();
            },
            () => ({ status: 'paused', paused_at: new Date() }),
          ],
          [
            'resume, a pause time stored',
            [
              seeded(1, {
                status: 'paused',
                paused_at: new Date('2026-10-20T05:00:00.000Z'),
              }),
            ],
            (s) => {
              s.status = 'active';
              s.paused_at = null;
            },
            () => ({ status: 'active', paused_at: null }),
          ],
          [
            'resume, no pause time stored',
            [withoutField(seeded(1, { status: 'paused' }), 'paused_at')],
            (s) => {
              s.status = 'active';
              s.paused_at = null;
            },
            () => ({ status: 'active', paused_at: null }),
          ],
          [
            'extend by 30 days',
            [seeded(1)],
            (s) => {
              const end = new Date(s.current_period_end as Date);
              end.setDate(end.getDate() + 30);
              s.current_period_end = end;
            },
            () => {
              const end = new Date('2026-11-01T05:00:00.000Z');
              end.setDate(end.getDate() + 30);
              return { current_period_end: end };
            },
          ],
          [
            'extend a row that stores no status',
            [withoutField(seeded(1), 'status')],
            (s) => {
              s.current_period_end = new Date('2026-12-08T05:00:00.000Z');
            },
            () => ({
              current_period_end: new Date('2026-12-08T05:00:00.000Z'),
            }),
          ],
          [
            'a change to the values the row holds',
            [seeded(1)],
            (s) => {
              s.status = 'active';
              s.paused_at = null;
            },
            () => ({ status: 'active', paused_at: null }),
          ],
          [
            'pause a row the schema refuses',
            [withoutField(seeded(1), 'plan_id')],
            (s) => {
              s.status = 'paused';
              s.paused_at = new Date();
            },
            () => ({ status: 'paused', paused_at: new Date() }),
          ],
        ];

        it.each(actions)(
          'an action: %s',
          async (_label, stored, apply, change) => {
            const before = await wire(stored, () =>
              main.action(oid(0x5b01), apply),
            );
            const after = await wire(stored, () =>
              adapter().change(idAt(0x5b01), async () => change()),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands.length).toBeGreaterThanOrEqual(1);
          },
        );

        it.each([
          [
            'with a change',
            () => ({ status: 'cancelled' }) as SubscriptionChange,
          ],
          [
            'with no change',
            () => ({ status: 'active' }) as SubscriptionChange,
          ],
        ])(
          'an action on a row deleted after the read: %s',
          async (_label, change) => {
            const gone = () =>
              collection('subscriptions')
                .deleteOne({ _id: oid(0x5b01) })
                .then(() => undefined);
            const before = await wire([seeded(1)], async () => {
              const subscription = await subscriptions
                .findById(oid(0x5b01))
                .exec();
              await gone();
              Object.assign(subscription!, change());
              await subscription!.save();
              return subscription!.toObject();
            });
            const after = await wire([seeded(1)], () =>
              adapter().change(idAt(0x5b01), async () => {
                await gone();
                return change();
              }),
            );
            expect(after).toStrictEqual(before);
            expect(after.error).toMatch(/^DocumentNotFoundError/);
          },
        );

        it('an action on an unknown id reads once and writes nothing', async () => {
          const before = await wire([seeded(1)], () =>
            main.action(oid(0x5b09), () => undefined),
          );
          const after = await wire([seeded(1)], () =>
            adapter().change(idAt(0x5b09), async () => ({ status: 'paused' })),
          );
          expect(after).toStrictEqual(before);
          expect(after.commands).toHaveLength(1);
        });
      });
    });
  },
);
