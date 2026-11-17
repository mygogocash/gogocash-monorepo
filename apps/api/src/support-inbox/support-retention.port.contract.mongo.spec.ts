import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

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
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import { describeSupportRetentionPortContract } from './support-retention.port.contract';

/**
 * #6468 Part 3: the support retention port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The collections carry the schema's own indexes, the unique ones included,
 * so a seed the real collections could not hold is refused here.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_MESSAGES = 'support_messages_failing';
const FAILING_MESSAGES_SOURCE = 'support_messages_failing_source';

describeLocalMongo(
  'MongoSupportRetentionAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_retention_${process.pid}_${Date.now()}`;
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
      await threads.createIndexes();
      await messages.createCollection();
      await messages.createIndexes();
      await connection.db!.createCollection(FAILING_THREADS_SOURCE);
      await connection.db!.createCollection(FAILING_MESSAGES_SOURCE);
      await createFailingView(
        connection,
        FAILING_THREADS_SOURCE,
        FAILING_THREADS,
      );
      await createFailingView(
        connection,
        FAILING_MESSAGES_SOURCE,
        FAILING_MESSAGES,
      );
      const failingThreadsSchema = SupportThreadSchema.clone();
      failingThreadsSchema.set('collection', FAILING_THREADS);
      brokenThreads = connection.model<SupportThreadDocument>(
        'SupportThreadFailing',
        failingThreadsSchema,
        FAILING_THREADS,
      );
      const failingMessagesSchema = SupportMessageSchema.clone();
      failingMessagesSchema.set('collection', FAILING_MESSAGES);
      brokenMessages = connection.model<SupportMessageDocument>(
        'SupportMessageFailing',
        failingMessagesSchema,
        FAILING_MESSAGES,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** Rows in order of id, ids as hex, without the version key. */
    async function stored(collection: string) {
      const rows = await connection
        .collection(collection)
        .find({}, { sort: { _id: 1 }, projection: { __v: 0 } })
        .toArray();
      return rows.map((row) => {
        const out: Record<string, unknown> = { ...row };
        for (const key of ['_id', 'gogocash_user_id', 'thread_id']) {
          const value = row[key];
          if (value instanceof Types.ObjectId) out[key] = value.toHexString();
        }
        return out;
      });
    }

    describeSupportRetentionPortContract('MongoDB', () => ({
      port: () => new MongoSupportRetentionAdapter(threads, messages),
      reset: async () => {
        await threads.deleteMany({});
        await messages.deleteMany({});
      },
      storeThread: async (row) => {
        await connection.collection(THREADS).insertOne({
          _id: new Types.ObjectId(row._id),
          channel: row.channel,
          channel_user_id: row.channel_user_id,
          ...(row.gogocash_user_id !== undefined
            ? {
                gogocash_user_id:
                  row.gogocash_user_id === null
                    ? null
                    : new Types.ObjectId(row.gogocash_user_id),
              }
            : {}),
          status: row.status,
          last_inbound_at: row.createdAt,
          ...(row.retain_until !== undefined
            ? { retain_until: row.retain_until }
            : {}),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          __v: 0,
        });
      },
      storeMessage: async (row) => {
        await connection.collection(MESSAGES).insertOne({
          _id: new Types.ObjectId(row._id),
          thread_id: new Types.ObjectId(row.thread_id),
          channel: row.channel,
          provider_message_id: row.provider_message_id,
          direction: row.direction,
          body: row.body,
          ...(row.sender_display_name !== undefined
            ? { sender_display_name: row.sender_display_name }
            : {}),
          kind: 'text',
          ...(row.createdAt !== undefined
            ? { createdAt: row.createdAt, updatedAt: row.createdAt }
            : {}),
          __v: 0,
        });
      },
      storedThreads: () => stored(THREADS),
      storedMessages: () => stored(MESSAGES),
      brokenPort: () =>
        new MongoSupportRetentionAdapter(brokenThreads, brokenMessages),
    }));

    it('keeps the collection names the sweep always wrote to', () => {
      expect(threads.collection.name).toBe(THREADS);
      expect(messages.collection.name).toBe(MESSAGES);
    });
  },
);
