import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { User, UserSchema } from '../user/schemas/user.schema';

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
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { describeSupportLineAutoAckPortContract } from './support-line-auto-ack.port.contract';

/**
 * #6468 Part 6: the LINE auto-ack port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The
 * support collections carry the schema's own indexes, the unique ones
 * included, so a seed the real collections could not hold is refused here, and
 * a duplicate message key is the server's own.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_MESSAGES = 'support_messages_failing';
const FAILING_MESSAGES_SOURCE = 'support_messages_failing_source';
const FAILING_USERS = 'users_failing';
const FAILING_USERS_SOURCE = 'users_failing_source';

describeLocalMongo(
  'MongoSupportLineAutoAckAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_line_auto_ack_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let threads: Model<SupportThreadDocument>;
    let messages: Model<SupportMessageDocument>;
    let users: Model<User>;
    let brokenThreads: Model<SupportThreadDocument>;
    let brokenMessages: Model<SupportMessageDocument>;
    let brokenUsers: Model<User>;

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
      users = connection.model<User>(User.name, UserSchema);
      await threads.createCollection();
      await threads.createIndexes();
      await messages.createCollection();
      await messages.createIndexes();
      await users.createCollection();
      for (const [source, view] of [
        [FAILING_THREADS_SOURCE, FAILING_THREADS],
        [FAILING_MESSAGES_SOURCE, FAILING_MESSAGES],
        [FAILING_USERS_SOURCE, FAILING_USERS],
      ]) {
        await connection.db!.createCollection(source);
        await createFailingView(connection, source, view);
      }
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
      const failingUsersSchema = UserSchema.clone();
      failingUsersSchema.set('collection', FAILING_USERS);
      brokenUsers = connection.model<User>(
        'UserFailing',
        failingUsersSchema,
        FAILING_USERS,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const usersCollection = () => users.collection.name;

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

    describeSupportLineAutoAckPortContract('MongoDB', () => ({
      port: () => new MongoSupportLineAutoAckAdapter(threads, messages, users),
      reset: async () => {
        await threads.deleteMany({});
        await messages.deleteMany({});
        await connection.collection(usersCollection()).deleteMany({});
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
          // Each of these is stored only when the fixture names it.
          ...Object.fromEntries(
            (['last_auto_ack_at', 'last_message_at', 'retain_until'] as const)
              .filter((key) => row[key] !== undefined)
              .map((key) => [key, row[key]]),
          ),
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
          kind: row.kind,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          __v: 0,
        });
      },
      storeMember: async (row) => {
        await connection.collection(usersCollection()).insertOne({
          _id: new Types.ObjectId(row._id),
          ...(row.locale !== undefined ? { locale: row.locale } : {}),
          __v: 0,
        });
      },
      storedThreads: () => stored(THREADS),
      storedMessages: () => stored(MESSAGES),
      storedMembers: () => stored(usersCollection()),
      brokenPort: () =>
        new MongoSupportLineAutoAckAdapter(
          brokenThreads,
          brokenMessages,
          brokenUsers,
        ),
      // A collection validator, as the server's own refusal of one write: code
      // 121, which is not a duplicate key. Reads, and writes that pass it, go on.
      refusingAcks: async (run) => {
        await connection.db!.command({
          collMod: MESSAGES,
          validator: { kind: { $ne: 'auto_reply' } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
        try {
          return await run();
        } finally {
          await connection.db!.command({
            collMod: MESSAGES,
            validator: {},
            validationLevel: 'off',
          });
        }
      },
    }));

    it('keeps the collection names the auto-ack always wrote to and read from', () => {
      expect(threads.collection.name).toBe(THREADS);
      expect(messages.collection.name).toBe(MESSAGES);
      expect(users.collection.name).toBe('users');
    });

    it('holds the unique keys the contract leans on: one message per channel and provider id, one thread per channel and user', async () => {
      const unique = async (model: Model<never>) =>
        (await model.collection.indexes())
          .filter((index) => index.unique)
          .map((index) => index.key);
      expect(await unique(messages as Model<never>)).toContainEqual({
        channel: 1,
        provider_message_id: 1,
      });
      expect(await unique(threads as Model<never>)).toContainEqual({
        channel: 1,
        channel_user_id: 1,
      });
    });
  },
);
