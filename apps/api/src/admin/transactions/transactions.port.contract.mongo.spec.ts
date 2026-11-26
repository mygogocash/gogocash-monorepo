import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import {
  describeTransactionsPortContract,
  type TransactionsCollection,
  type TransactionsContractHarness,
} from './transactions.port.contract';

/**
 * #6405 Part 2: the transactions port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one), through the
 * schemas' own models, so Mongoose casts every filter and update as in
 * production. The connection neither builds indexes nor creates collections
 * by itself. Rows go in through the driver, as given. The broken store is a
 * view over each collection, which fails every read and refuses every write.
 * A race (another writer between a read and the flag write) is the next
 * `findOneAndUpdate` of a conversion or withdrawal running a hook first.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('TransactionsPort on a real MongoDB (#6405 Part 2)', () => {
  jest.setTimeout(120_000);
  const database = `transactions_port_6405_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let conversions: Model<Conversion>;
  let withdraws: Model<Withdraw>;
  let accounts: Model<UserMyCashback>;
  let events: Model<AdminActivityEvent>;
  let broken: Model<unknown>[];
  const downCodes = new Set<number>();
  let pendingWriteHook: (() => Promise<void>) | null = null;

  const modelOf = (collection: TransactionsCollection): Model<unknown> =>
    ({
      conversions,
      withdrawals: withdraws,
      accounts,
      events,
    })[collection] as Model<unknown>;

  /** The model, except that its next flag write runs the pending hook first. */
  const racing = (model: Model<unknown>) =>
    new Proxy(model, {
      get(target, property, receiver) {
        if (property !== 'findOneAndUpdate') {
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (filter: object, update: object, options: object) => ({
          lean: () => ({
            exec: async () => {
              const hook = pendingWriteHook;
              pendingWriteHook = null;
              if (hook) await hook();
              return target
                .findOneAndUpdate(filter, update, options)
                .lean()
                .exec();
            },
          }),
        });
      },
    });

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    conversions = connection.model(Conversion.name, ConversionSchema);
    withdraws = connection.model(Withdraw.name, WithdrawSchema);
    accounts = connection.model(UserMyCashback.name, UserMyCashbackSchema);
    events = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    const models = [
      conversions,
      withdraws,
      accounts,
      events,
    ] as Model<unknown>[];
    for (const model of models) await model.createCollection();
    broken = [];
    for (const model of models) {
      const name = `${model.collection.name}_failing`;
      await createFailingView(connection, model.collection.name, name);
      broken.push(
        connection.model(`${model.modelName}Failing`, model.schema, name),
      );
    }
    const [brokenConversions, brokenWithdraws, , brokenEvents] = broken;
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
    await sample(() => brokenConversions.find().lean().exec());
    await sample(() => brokenConversions.countDocuments({}).exec());
    await sample(() =>
      brokenWithdraws
        .findOneAndUpdate(
          { _id: new Types.ObjectId() },
          { $set: { flagged: false } },
          { returnDocument: 'after' },
        )
        .lean()
        .exec(),
    );
    await sample(async () =>
      brokenEvents.updateOne(
        { _id: new Types.ObjectId() },
        { $set: { 'metadata.market': 'TH' } },
      ),
    );
    await sample(async () => {
      for await (const _event of brokenEvents.find({}).lean().cursor()) {
        // The view fails on the first batch.
      }
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness = (): TransactionsContractHarness => {
    const portOver = (rowModels: (model: Model<unknown>) => unknown) =>
      new MongoTransactionsAdapter(
        rowModels(conversions as Model<unknown>) as never,
        rowModels(withdraws as Model<unknown>) as never,
        accounts,
        events,
      );
    return {
      port: () => portOver((model) => model),
      portRacing: (hook) => {
        pendingWriteHook = hook;
        return portOver(racing);
      },
      reset: async () => {
        pendingWriteHook = null;
        for (const model of [conversions, withdraws, accounts, events]) {
          await (model as Model<unknown>).collection.deleteMany({});
        }
      },
      insert: async (rows) => {
        for (const [collection, list] of Object.entries(rows) as Array<
          [TransactionsCollection, Record<string, unknown>[] | undefined]
        >) {
          if (list?.length) {
            await modelOf(collection).collection.insertMany(
              list.map((row) => ({ ...row })) as never[],
            );
          }
        }
      },
      stored: async (collection) =>
        (await modelOf(collection)
          .collection.find()
          .toArray()) as unknown as Record<string, unknown>[],
      set: async (collection, id, fields) => {
        await modelOf(collection).collection.updateOne(
          { _id: id as never },
          {
            $set: fields,
          },
        );
      },
      idOf: (hex) => new Types.ObjectId(hex),
      hexOf: (id) => (id as Types.ObjectId).toHexString(),
      brokenPort: () =>
        new MongoTransactionsAdapter(
          ...(broken as [never, never, never, never]),
        ),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    };
  };

  describeTransactionsPortContract('MongoDB', harness);

  describe('on MongoDB only', () => {
    it('reads and writes the collections the schemas name', () => {
      expect(
        [conversions, withdraws, accounts, events].map(
          (model) => (model as Model<unknown>).collection.name,
        ),
      ).toEqual([
        'conversions',
        'withdraws',
        'usermycashbacks',
        'admin_activity_events',
      ]);
    });
  });
});
