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
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { describeSupportInboxSendPortContract } from './support-inbox-send.port.contract';

/**
 * #6468 Part 9a: the support send port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';

describeLocalMongo(
  'MongoSupportInboxSendAdapter on a real MongoDB (#6468 Part 9a)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_send_${process.pid}_${Date.now()}`;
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
      await connection.db!.createCollection('support_threads_failing_source');
      await connection.db!.createCollection('support_messages_failing_source');
      await createFailingView(
        connection,
        'support_threads_failing_source',
        'support_threads_failing',
      );
      await createFailingView(
        connection,
        'support_messages_failing_source',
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

    describeSupportInboxSendPortContract('MongoDB', () => ({
      port: () => new MongoSupportInboxSendAdapter(threads, messages),
      reset: async () => {
        await connection.collection(THREADS).deleteMany({});
        await connection.collection(MESSAGES).deleteMany({});
      },
      storeThread: async (row) => {
        await connection.collection(THREADS).insertOne({
          _id: new Types.ObjectId(row._id),
          channel: row.channel,
          channel_user_id: row.channel_user_id,
          status: row.status,
          last_inbound_at: row.last_inbound_at,
          ...(row.last_message_at
            ? { last_message_at: row.last_message_at }
            : {}),
          ...(row.retain_until ? { retain_until: row.retain_until } : {}),
          ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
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
          ...(row.delivery_state ? { delivery_state: row.delivery_state } : {}),
          ...(row.provider_retry_key
            ? { provider_retry_key: row.provider_retry_key }
            : {}),
          ...(row.sent_by_admin_id !== undefined
            ? { sent_by_admin_id: row.sent_by_admin_id }
            : {}),
          ...(row.delivery_kind ? { delivery_kind: row.delivery_kind } : {}),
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
      storedMessages: async () => {
        const rows = await connection
          .collection(MESSAGES)
          .find({}, { sort: { _id: 1 }, projection: { __v: 0 } })
          .toArray();
        return rows.map((row) => ({
          ...row,
          _id: (row._id as Types.ObjectId).toHexString(),
          thread_id: (row.thread_id as Types.ObjectId).toHexString(),
        }));
      },
      brokenPort: () =>
        new MongoSupportInboxSendAdapter(brokenThreads, brokenMessages),
    }));
  },
);
