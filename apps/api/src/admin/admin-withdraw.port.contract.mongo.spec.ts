import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAdminWithdrawAdapter } from './admin-withdraw.mongo.adapter';
import {
  describeAdminWithdrawPortContract,
  type AdminWithdrawStore,
} from './admin-withdraw.port.contract';
import {
  withFrozenMongooseClock,
  withdrawAsRead,
} from './testing/fake-admin-withdraw-models';

/**
 * #6405 Part 32d: the admin withdraw port (the list and summary reads) on a
 * REAL MongoDB replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI (`npm run test:mongo`).
 *
 * The two collections are made with their schemas' own indexes (the pending
 * manual withdrawal key among them, which the Part 32e1 duplicate cases
 * meet). The broken port runs on a second database of the same client, in
 * which each collection is a view that fails every read and refuses every
 * write. The runs come from the real `MongoTransactionAdapter` on the same
 * connection. A stored withdrawal as the
 * schema reads it back is the withdrawal model's own hydration
 * (`withdrawAsRead`, the real schema on a connection that never opens).
 * Populate is MongoDB's own here: the page's member comes from a second
 * query Mongoose sends to `users`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = { withdraws: Model<Withdraw>; users: Model<User> };

function modelsOn(connection: Connection): Models {
  return {
    withdraws: connection.model<Withdraw>(Withdraw.name, WithdrawSchema),
    users: connection.model<User>(User.name, UserSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminWithdrawAdapter(models.withdraws, models.users);

describeLocalMongo(
  'MongoAdminWithdrawAdapter on a real MongoDB (#6405 Part 32d)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_withdraw_${process.pid}_${Date.now()}`;
    let connection: Connection | undefined;
    let brokenConnection: Connection | undefined;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: AdminWithdrawStore) =>
      connection!.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      // One client serves both databases: closing the working connection
      // closes it for the broken one too, so it closes last, whatever the
      // drops do.
      try {
        await brokenConnection?.dropDatabase();
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
    });

    const reset = async () => {
      for (const kind of ['withdraws', 'users'] as const) {
        await collectionOf(kind).deleteMany({});
      }
    };

    describeAdminWithdrawPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset,
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      asRead: (row) => withdrawAsRead(row),
      brokenPort: () => adapterOn(brokenModels),
      isStoreFailure: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        ((error.code === 2 && /can't \$divide by zero/.test(error.message)) ||
          (error.code === 166 &&
            /is a view, not a collection/.test(error.message))),
      transactions: () => new MongoTransactionAdapter(connection!),
      stored: async (kind) => collectionOf(kind).find({}).toArray(),
      withFrozenClock: (at, fn) => withFrozenMongooseClock(at, fn),
    }));

    describe('what only a real store shows', () => {
      beforeEach(reset);

      it('reads the two collections the admin withdrawal list always used', () => {
        expect(models.withdraws.collection.collectionName).toBe('withdraws');
        expect(models.users.collection.collectionName).toBe('users');
      });

      it('lets one of two runs that race on the same compare-and-set win: the other conflicts, runs again after the commit, and misses (#6405 Part 32e1)', async () => {
        const id = new mongoose.Types.ObjectId('6405e1c00000000000000e01');
        await collectionOf('withdraws').insertOne({
          _id: id,
          user_id: new mongoose.Types.ObjectId('6405e1b00000000000000e01'),
          status: 'pending',
          method: 'bank_transfer',
        } as never);
        const transactions = new MongoTransactionAdapter(connection!);
        const cas = { _id: id, status: 'pending' };
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let wrote!: () => void;
        const firstWrote = new Promise<void>((resolve) => {
          wrote = resolve;
        });
        let secondAttempts = 0;

        // The first run writes, then holds its transaction open until the
        // second run has met its write and been run again at least once.
        const first = transactions.run(async (tx) => {
          const row = await adapterOn(models).casWithdrawInRun(tx, cas, {
            $set: { status: 'approved', approved_by: 'synthetic-admin-1' },
          });
          wrote();
          await held;
          return row;
        });
        // Watched from the start: a first run that fails before its write
        // fails the case with its own error, not a time-out.
        const firstSettled = first.then(
          (value: unknown) => ({ settled: 'fulfilled', value }),
          (reason: unknown) => ({ settled: 'rejected', reason }),
        );
        let second: Promise<unknown> | undefined;
        // A run that never conflicts must not hold the first one forever.
        const guard = setTimeout(release, 15_000);
        try {
          await expect(
            Promise.race([firstWrote.then(() => 'wrote'), firstSettled]),
          ).resolves.toBe('wrote');
          second = transactions.run(async (tx) => {
            secondAttempts += 1;
            if (secondAttempts === 2) release();
            return adapterOn(models).casWithdrawInRun(tx, cas, {
              $set: { status: 'rejected', approved_by: 'synthetic-admin-2' },
            });
          });
          const [won, lost] = await Promise.allSettled([first, second]);
          expect(won).toMatchObject({
            status: 'fulfilled',
            value: { status: 'approved', approved_by: 'synthetic-admin-1' },
          });
          expect(lost).toEqual({ status: 'fulfilled', value: null });
          expect(secondAttempts).toBeGreaterThanOrEqual(2);
        } finally {
          clearTimeout(guard);
          // Every run started ends, and closes its session, before the next case.
          release();
          await Promise.allSettled([first, second]);
        }
        await expect(
          collectionOf('withdraws').findOne({ _id: id }),
        ).resolves.toMatchObject({
          status: 'approved',
          approved_by: 'synthetic-admin-1',
        });
      });

      it('refuses a second member with the same id_firebase, as the fake does', async () => {
        const first = {
          _id: new mongoose.Types.ObjectId('6405d2b00000000000000c01'),
          id_firebase: 'synthetic-firebase-c1',
        };
        await collectionOf('users').insertOne(first as never);
        await expect(
          collectionOf('users').insertOne({
            _id: new mongoose.Types.ObjectId('6405d2b00000000000000c02'),
            id_firebase: 'synthetic-firebase-c1',
          } as never),
        ).rejects.toMatchObject({ code: 11000 });
        await expect(collectionOf('users').countDocuments({})).resolves.toBe(1);
      });
    });
  },
);
