import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  type LoggedCommand,
  transactionCommandLog,
} from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { pinObjectIds } from '../membership/testing/recording-kit';
import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from './schemas/subscription-plan.schema';
import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';
import { describeSubscriptionPlansPortContract } from './subscription-plans.port.contract';

/**
 * #6402 Part 22: the subscription plans port on a real MongoDB replica set,
 * with the real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
 *
 * The collection is the model's own (`subscriptionplans`), with no index
 * built. The broken store is a view over it, which fails every read and
 * refuses every write. The MongoDB-only cases below pin what the store-neutral
 * contract cannot: the BSON types a row keeps (the routes answer them and the
 * audit event stores them), that a plan stored under its id as text is never
 * read or written by id, that each read and write of a run goes out in the
 * run's transaction, and that every method sends, byte for byte, the command
 * the service sent before the move.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

describeLocalMongo(
  'MongoSubscriptionPlansAdapter on a real MongoDB (#6402 Part 22)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_subscription_plans_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let plans: Model<SubscriptionPlan>;
    let brokenPlans: Model<SubscriptionPlan>;
    /** The codes the failing view raises, sampled: reads and writes, in a run and outside. */
    const downCodes = new Set<number>();

    /** `work` in a transaction of its own, as `SubscriptionsService.inTransaction` ran it before the move. */
    const mainTransaction = async <T>(
      work: (session: mongoose.ClientSession) => Promise<T>,
    ): Promise<T> => {
      const session = await plans.db.startSession();
      try {
        return await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      plans = connection.model(SubscriptionPlan.name, SubscriptionPlanSchema);
      await plans.createCollection();
      await plans.createIndexes();
      await createFailingView(
        connection,
        plans.collection.name,
        `${plans.collection.name}_failing`,
      );
      brokenPlans = connection.model(
        `${SubscriptionPlan.name}Failing`,
        SubscriptionPlanSchema,
        `${plans.collection.name}_failing`,
      ) as unknown as Model<SubscriptionPlan>;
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
      // A plan the schema accepts, so the write reaches the server.
      const valid = {
        name: 'x',
        description: 'x',
        price: 1,
        billing_cycle: 'monthly',
      };
      await sample(() => brokenPlans.find().lean().exec());
      await sample(() => brokenPlans.create([valid]));
      await sample(() =>
        mainTransaction((session) =>
          brokenPlans.find().session(session).lean().exec(),
        ),
      );
      await sample(() =>
        mainTransaction((session) => brokenPlans.create([valid], { session })),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenPlans
            .findByIdAndUpdate(oid(1), { $set: { price: 2 } }, { session })
            .exec(),
        ),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenPlans.deleteOne({ _id: oid(1) }, { session }).exec(),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoSubscriptionPlansAdapter(plans);
    const transactions = () => new MongoTransactionAdapter(connection);
    const reset = async () => {
      await plans.deleteMany({});
    };
    const insert = async (rows: Array<Record<string, unknown>>) => {
      if (rows.length > 0) await plans.collection.insertMany(rows);
    };

    describeSubscriptionPlansPortContract('MongoDB', () => ({
      port: adapter,
      transactions,
      reset,
      insert,
      storedPlan: async (hex) =>
        plans.collection.findOne({ _id: new Types.ObjectId(hex) }),
      storedIds: async () =>
        (await plans.collection.find({}, { projection: { _id: 1 } }).toArray())
          .filter((row) => row._id instanceof Types.ObjectId)
          .map((row) => (row._id as Types.ObjectId).toHexString())
          .sort(),
      idOf: (hex) => new Types.ObjectId(hex),
      hexOf: (id) => (id as Types.ObjectId).toHexString(),
      idAt,
      brokenPort: () => new MongoSubscriptionPlansAdapter(brokenPlans),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const seeded = (n: number, fields: Record<string, unknown> = {}) => ({
        _id: oid(n),
        name: `Plan ${n}`,
        description: 'Synthetic',
        price: 100 + n,
        currency: 'THB',
        billing_cycle: 'monthly',
        features: ['Perk'],
        trial_days: 0,
        is_active: true,
        createdAt: new Date('2026-10-01T05:00:00.000Z'),
        updatedAt: new Date('2026-10-01T05:00:00.000Z'),
        __v: 0,
        ...fields,
      });

      it("uses the plan model's own collection with only its _id index", async () => {
        expect(plans.collection.name).toBe('subscriptionplans');
        const indexes = await plans.collection.indexes();
        expect(indexes.map((index) => index.key)).toEqual([{ _id: 1 }]);
      });

      it('keeps the BSON types the store answers: ids stay ObjectIds and dates stay dates', async () => {
        await insert([seeded(1)]);

        const [listed] = await adapter().listCheapestFirst();
        const [found, updated, created] = await transactions().run(
          async (tx) => [
            await adapter().findById(idAt(1), tx),
            await adapter().update(idAt(1), { price: 5 }, tx),
            await adapter().create(
              {
                name: 'Made',
                description: 'Synthetic',
                price: 1,
                billing_cycle: 'yearly',
              },
              tx,
            ),
          ],
        );

        for (const row of [listed, found, updated, created]) {
          expect(row?._id).toBeInstanceOf(Types.ObjectId);
          expect(row?.createdAt).toBeInstanceOf(Date);
          expect(row?.updatedAt).toBeInstanceOf(Date);
          expect(Array.isArray(row?.features)).toBe(true);
          expect(Object.getPrototypeOf(row?.features)).toBe(Array.prototype);
        }
      });

      it('never reads, updates or deletes a plan stored under its id as text', async () => {
        const asText = { ...seeded(1), _id: idAt(1) };
        await insert([asText]);

        await expect(adapter().findById(idAt(1))).resolves.toBeNull();
        await expect(
          transactions().run((tx) =>
            adapter().update(idAt(1), { price: 9 }, tx),
          ),
        ).resolves.toBeNull();
        await expect(
          transactions().run((tx) => adapter().deleteById(idAt(1), tx)),
        ).resolves.toBe(0);
        expect(await plans.collection.find({}).toArray()).toEqual([asText]);
      });

      it("sends each read and write of a run in the run's transaction, and a read outside a run in none", async () => {
        await insert([seeded(1), seeded(2)]);
        const log = transactionCommandLog(() => connection);
        log.begin();
        await adapter().listCheapestFirst();
        await adapter().findById(idAt(1));
        await transactions().run(async (tx) => {
          await adapter().findById(idAt(1), tx);
          await adapter().update(idAt(1), { price: 7 }, tx);
          await adapter().deleteById(idAt(2), tx);
          await adapter().create(
            {
              name: 'Made',
              description: 'Synthetic',
              price: 1,
              billing_cycle: 'yearly',
            },
            tx,
          );
        });
        const marks = (log.end() as LoggedCommand[]).map((entry) =>
          'collection' in entry
            ? `${entry.op} ${entry.collection} ${entry.transaction}`
            : entry.op,
        );

        expect(marks).toEqual([
          'find subscriptionplans none',
          'find subscriptionplans none',
          'find subscriptionplans starts',
          'findAndModify subscriptionplans in',
          'delete subscriptionplans in',
          'insert subscriptionplans in',
          'commitTransaction',
        ]);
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

        /** The commands `run` sends from the same stored plans, ids minted alike. */
        async function commandsOf(run: () => Promise<unknown>) {
          await reset();
          await insert([seeded(1), seeded(2)]);
          pinObjectIds();
          const log = transactionCommandLog(() => connection);
          log.begin();
          await run();
          return log.end();
        }
        const body = {
          name: 'Synthetic Plan Created',
          description: 'Synthetic description',
          price: 59,
          currency: 'USD',
          billing_cycle: 'yearly',
          features: ['A', 'B'],
          trial_days: 14,
          is_active: false,
        };
        const patch = { description: 'Changed', price: 0, is_active: true };

        it('the plan list', async () => {
          const before = await commandsOf(() =>
            plans.find().sort({ price: 1 }).lean().exec(),
          );
          const after = await commandsOf(() => adapter().listCheapestFirst());
          expect(after).toStrictEqual(before);
          expect(after).toHaveLength(1);
        });

        it('a plan create in its transaction', async () => {
          const before = await commandsOf(() =>
            mainTransaction((session) => plans.create([body], { session })),
          );
          const after = await commandsOf(() =>
            transactions().run((tx) => adapter().create(body, tx)),
          );
          expect(after).toStrictEqual(before);
          expect(after).toHaveLength(2);
        });

        it('a plan edit: the read and the update in their transaction', async () => {
          const planId = oid(1);
          const before = await commandsOf(() =>
            mainTransaction(async (session) => {
              await plans.findById(planId).session(session).lean().exec();
              await plans
                .findByIdAndUpdate(
                  planId,
                  { $set: patch },
                  { returnDocument: 'after', session },
                )
                .lean()
                .exec();
            }),
          );
          const after = await commandsOf(() =>
            transactions().run(async (tx) => {
              await adapter().findById(idAt(1), tx);
              await adapter().update(idAt(1), patch, tx);
            }),
          );
          expect(after).toStrictEqual(before);
          expect(after).toHaveLength(3);
        });

        it('a plan edit with an empty patch', async () => {
          const before = await commandsOf(() =>
            mainTransaction((session) =>
              plans
                .findByIdAndUpdate(
                  oid(1),
                  { $set: {} },
                  { returnDocument: 'after', session },
                )
                .lean()
                .exec(),
            ),
          );
          const after = await commandsOf(() =>
            transactions().run((tx) => adapter().update(idAt(1), {}, tx)),
          );
          expect(after).toStrictEqual(before);
        });

        it('a plan delete: the read and the delete in their transaction', async () => {
          const planId = oid(2);
          const before = await commandsOf(() =>
            mainTransaction(async (session) => {
              await plans.findById(planId).session(session).lean().exec();
              await plans.deleteOne({ _id: planId }, { session }).exec();
            }),
          );
          const after = await commandsOf(() =>
            transactions().run(async (tx) => {
              await adapter().findById(idAt(2), tx);
              await adapter().deleteById(idAt(2), tx);
            }),
          );
          expect(after).toStrictEqual(before);
          expect(after).toHaveLength(3);
        });
      });
    });
  },
);
