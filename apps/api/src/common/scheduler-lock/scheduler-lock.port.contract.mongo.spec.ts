import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSchedulerLockAdapter } from './scheduler-lock.mongo.adapter';
import { describeSchedulerLockPortContract } from './scheduler-lock.port.contract';
import { SchedulerLock, SchedulerLockSchema } from './scheduler-lock.schema';

/**
 * #6396 Part 4: the scheduler-lock port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoSchedulerLockAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_scheduler_lock_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let lockModel: Model<SchedulerLock>;
    let broken: Model<SchedulerLock>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      await lockModel.createCollection();
      await lockModel.createIndexes();
      await createFailingView(
        connection,
        lockModel.collection.name,
        'scheduler_locks_failing',
      );
      broken = connection.model<SchedulerLock>(
        `${SchedulerLock.name}Failing`,
        SchedulerLockSchema,
        'scheduler_locks_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSchedulerLockPortContract('MongoDB', () => ({
      port: () => new MongoSchedulerLockAdapter(lockModel),
      reset: async () => {
        await lockModel.deleteMany({});
      },
      stored: async (lockKey: string) => {
        const doc = await connection
          .collection(lockModel.collection.name)
          .findOne({ _id: lockKey } as never);
        if (!doc) return null;
        const row = { ...doc } as Record<string, unknown>;
        delete row.__v;
        return row;
      },
      expire: async (lockKey: string) => {
        await lockModel.updateOne(
          { _id: lockKey },
          [{ $set: { expires_at: { $subtract: ['$$NOW', 1000] } } }],
          { updatePipeline: true },
        );
      },
      brokenPort: () => new MongoSchedulerLockAdapter(broken),
    }));
  },
);
