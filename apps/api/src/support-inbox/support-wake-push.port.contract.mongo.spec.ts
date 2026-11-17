import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  SupportThread,
  SupportThreadSchema,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { describeSupportWakePushPortContract } from './support-wake-push.port.contract';

/**
 * #6468 Part 2: the support wake push port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_SOURCE = 'support_threads_failing_source';

describeLocalMongo(
  'MongoSupportWakePushAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_wake_push_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let threads: Model<SupportThreadDocument>;
    let brokenThreads: Model<SupportThreadDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      threads = connection.model<SupportThreadDocument>(
        SupportThread.name,
        SupportThreadSchema,
      );
      await threads.createCollection();
      await connection.db!.createCollection(FAILING_SOURCE);
      await createFailingView(connection, FAILING_SOURCE, FAILING_THREADS);
      const failingSchema = SupportThreadSchema.clone();
      failingSchema.set('collection', FAILING_THREADS);
      brokenThreads = connection.model<SupportThreadDocument>(
        'SupportThreadFailing',
        failingSchema,
        FAILING_THREADS,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSupportWakePushPortContract('MongoDB', () => ({
      port: () => new MongoSupportWakePushAdapter(threads),
      reset: async () => {
        await threads.deleteMany({});
      },
      storeThread: async (row) => {
        await connection.collection(THREADS).insertOne({
          _id: new Types.ObjectId(row._id),
          channel: row.channel,
          channel_user_id: row.channel_user_id,
          status: row.status,
          last_inbound_at: row.createdAt,
          ...(row.last_member_push_at !== undefined
            ? { last_member_push_at: row.last_member_push_at }
            : {}),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          __v: 0,
        });
      },
      storedThreads: async () => {
        const rows = await connection
          .collection(THREADS)
          .find({}, { sort: { _id: 1 }, projection: { __v: 0 } })
          .toArray();
        return rows.map((row) => ({
          ...row,
          _id: (row._id as Types.ObjectId).toHexString(),
        }));
      },
      brokenPort: () => new MongoSupportWakePushAdapter(brokenThreads),
    }));

    it('keeps the collection name the service always wrote to', () => {
      expect(threads.collection.name).toBe(THREADS);
    });
  },
);
