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
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { describeSupportInboxListPortContract } from './support-inbox-list.port.contract';

/**
 * #6468 Part 7a: the inbox list port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The
 * support collections carry the schema's own indexes, as production does, so
 * the server plans each read as it does there.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_USERS = 'users_failing';
const FAILING_USERS_SOURCE = 'users_failing_source';

type Row = Record<string, unknown>;

/** A fixture as stored: the named ids as ObjectIds, and `undefined` left out. */
function stored(row: object, idKeys: readonly string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) continue;
    out[key] =
      idKeys.includes(key) && typeof value === 'string'
        ? new Types.ObjectId(value)
        : value;
  }
  return out;
}

describeLocalMongo(
  'MongoSupportInboxListAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_inbox_list_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let threads: Model<SupportThreadDocument>;
    let messages: Model<SupportMessageDocument>;
    let users: Model<User>;
    let brokenThreads: Model<SupportThreadDocument>;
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

    describeSupportInboxListPortContract('MongoDB', () => ({
      port: () => new MongoSupportInboxListAdapter(threads, users),
      reset: async () => {
        await connection.collection(THREADS).deleteMany({});
        await connection.collection(MESSAGES).deleteMany({});
        await connection.collection(usersCollection()).deleteMany({});
      },
      storeThread: async (row) => {
        await connection
          .collection(THREADS)
          .insertOne(stored({ ...row, __v: 0 }, ['_id', 'gogocash_user_id']));
      },
      storeMessage: async (row) => {
        await connection
          .collection(MESSAGES)
          .insertOne(stored({ ...row, __v: 0 }, ['_id', 'thread_id']));
      },
      storeMember: async (row) => {
        await connection
          .collection(usersCollection())
          .insertOne(stored({ ...row, __v: 0 }, ['_id']));
      },
      brokenPort: () =>
        new MongoSupportInboxListAdapter(brokenThreads, brokenUsers),
    }));

    it('keeps the collection names the list reads and joins: the chats, the messages and the members', () => {
      expect(threads.collection.name).toBe(THREADS);
      expect(messages.collection.name).toBe(MESSAGES);
      expect(users.collection.name).toBe('users');
    });

    it("holds the indexes the list's reads are planned on", async () => {
      const keys = async (model: Model<never>) =>
        (await model.collection.indexes()).map((index) => index.key);
      expect(await keys(threads as Model<never>)).toEqual(
        expect.arrayContaining([
          { last_message_at: -1, _id: -1 },
          { last_inbound_at: -1 },
          { gogocash_user_id: 1 },
        ]),
      );
      expect(await keys(messages as Model<never>)).toEqual(
        expect.arrayContaining([{ thread_id: 1, createdAt: 1, _id: 1 }]),
      );
    });
  },
);
