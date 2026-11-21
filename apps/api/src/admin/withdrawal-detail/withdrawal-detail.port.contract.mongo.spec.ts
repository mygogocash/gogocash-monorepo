import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoWithdrawalDetailAdapter } from './withdrawal-detail.mongo.adapter';
import { describeWithdrawalDetailPortContract } from './withdrawal-detail.port.contract';

/**
 * #6402 Part 6: the withdrawal detail port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collection is made with the schema's own indexes, so every seed obeys
 * the unique ones. The broken port runs on a second database in which the
 * collection is a view under its real name that fails every read. The
 * collection name is pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoWithdrawalDetailAdapter on a real MongoDB (#6402 Part 6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_withdrawal_detail_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let withdraws: Model<Withdraw>;
    let brokenWithdraws: Model<Withdraw>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      withdraws = connection.model(Withdraw.name, WithdrawSchema);
      await withdraws.createCollection();
      await withdraws.createIndexes();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenWithdraws = brokenConnection.model(Withdraw.name, WithdrawSchema);
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(
        brokenConnection,
        'failing_source',
        withdraws.collection.collectionName,
      );
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeWithdrawalDetailPortContract('MongoDB', () => ({
      port: () => new MongoWithdrawalDetailAdapter(withdraws),
      reset: async () => {
        await connection
          .collection(withdraws.collection.collectionName)
          .deleteMany({});
      },
      store: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(withdraws.collection.collectionName)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => new MongoWithdrawalDetailAdapter(brokenWithdraws),
    }));

    it('reads the collection the detail always read', () => {
      expect(withdraws.collection.collectionName).toBe('withdraws');
    });
  },
);
