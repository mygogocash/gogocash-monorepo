import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { createFailingView } from '../test-support/mongo-port-contract';

import {
  SupportMessage,
  SupportMessageSchema,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { describeSupportInboxStorePortContract } from './support-inbox-store.port.contract';

/**
 * #6468 Part 9b: the support store port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The unique message key the store relies on is built before the contract.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';

describeLocalMongo(
  'MongoSupportInboxStoreAdapter on a real MongoDB (#6468 Part 9b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_store_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let threads: Model<SupportThreadDocument>;
    let messages: Model<SupportMessageDocument>;
    let brokenThreads: Model<SupportThreadDocument>;
    let brokenMessages: Model<SupportMessageDocument>;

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
      messages = connection.model<SupportMessageDocument>(
        SupportMessage.name,
        SupportMessageSchema,
      );
      await threads.createCollection();
      await messages.createCollection();
      await messages.collection.createIndex(
        { channel: 1, provider_message_id: 1 },
        { unique: true },
      );
      await connection.db!.createCollection('support_store_failing_source');
      await createFailingView(
        connection,
        'support_store_failing_source',
        'support_threads_failing',
      );
      await createFailingView(
        connection,
        'support_store_failing_source',
        'support_messages_failing',
      );
      const failingThreads = SupportThreadSchema.clone();
      failingThreads.set('collection', 'support_threads_failing');
      const failingMessages = SupportMessageSchema.clone();
      failingMessages.set('collection', 'support_messages_failing');
      brokenThreads = connection.model<SupportThreadDocument>(
        'SupportThreadFailing',
        failingThreads,
        'support_threads_failing',
      );
      brokenMessages = connection.model<SupportMessageDocument>(
        'SupportMessageFailing',
        failingMessages,
        'support_messages_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSupportInboxStorePortContract('MongoDB', () => ({
      store: () => new MongoSupportInboxStoreAdapter(threads, messages),
      failing: () =>
        new MongoSupportInboxStoreAdapter(brokenThreads, brokenMessages),
      reset: async () => {
        await connection.collection(THREADS).deleteMany({});
        await connection.collection(MESSAGES).deleteMany({});
      },
      seed: async (rows) => {
        for (const row of rows.threads ?? []) {
          await connection.collection(THREADS).insertOne({ ...row });
        }
        for (const row of rows.messages ?? []) {
          await connection.collection(MESSAGES).insertOne({ ...row });
        }
      },
      threads: () =>
        connection.collection(THREADS).find({}).sort({ _id: 1 }).toArray(),
      messages: () =>
        connection.collection(MESSAGES).find({}).sort({ _id: 1 }).toArray(),
      removeThread: async (id) => {
        await connection
          .collection(THREADS)
          .deleteOne({ _id: new Types.ObjectId(id) });
      },
    }));
  },
);
