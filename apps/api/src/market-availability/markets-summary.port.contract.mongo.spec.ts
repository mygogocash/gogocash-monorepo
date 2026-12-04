import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoMarketsSummaryAdapter } from './markets-summary.mongo.adapter';
import { describeMarketsSummaryPortContract } from './markets-summary.port.contract';

/**
 * #6396 Part 9: the markets-summary port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * No index is built: the counts read no index, and the users collection's
 * unique indexes would refuse the synthetic accounts that share a missing
 * field.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoMarketsSummaryAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_markets_summary_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<unknown>;
    let withdraws: Model<unknown>;
    let brokenUsers: Model<unknown>;
    let brokenWithdraws: Model<unknown>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema) as never;
      withdraws = connection.model(Withdraw.name, WithdrawSchema) as never;
      for (const ready of [users, withdraws]) {
        await ready.createCollection();
      }
      await createFailingView(
        connection,
        users.collection.name,
        'users_failing',
      );
      await createFailingView(
        connection,
        withdraws.collection.name,
        'withdraws_failing',
      );
      brokenUsers = connection.model(
        `${User.name}Failing`,
        UserSchema,
        'users_failing',
      ) as never;
      brokenWithdraws = connection.model(
        `${Withdraw.name}Failing`,
        WithdrawSchema,
        'withdraws_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeMarketsSummaryPortContract('MongoDB', () => ({
      port: () =>
        new MongoMarketsSummaryAdapter(users as never, withdraws as never),
      reset: async () => {
        await users.deleteMany({});
        await withdraws.deleteMany({});
      },
      storeUser: async (row) => {
        await connection
          .collection(users.collection.name)
          .insertOne({ ...row });
      },
      storeWithdraw: async (row) => {
        await connection
          .collection(withdraws.collection.name)
          .insertOne({ ...row });
      },
      parentId: () => new mongoose.Types.ObjectId(),
      brokenPort: () =>
        new MongoMarketsSummaryAdapter(
          brokenUsers as never,
          brokenWithdraws as never,
        ),
    }));

    it('counts the users and withdraws collections', () => {
      expect(users.collection.name).toBe('users');
      expect(withdraws.collection.name).toBe('withdraws');
    });
  },
);
