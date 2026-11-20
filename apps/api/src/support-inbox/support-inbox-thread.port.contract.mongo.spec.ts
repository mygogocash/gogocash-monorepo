import mongoose, { type Connection, type Model } from 'mongoose';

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
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { describeSupportInboxThreadPortContract } from './support-inbox-thread.port.contract';
import {
  inIdOrder,
  readMessageRow,
  readThreadRow,
  storedMemberRow,
  storedMessageRow,
  storedThreadRow,
} from './testing/fake-support-inbox-thread-store';

/**
 * #6468 Part 8: the thread port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The support
 * collections carry the schema's own indexes, as production does, so the
 * unique keys a write leans on are the server's.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const FAILING = {
  threads: ['support_threads_failing_source', 'support_threads_failing'],
  messages: ['support_messages_failing_source', 'support_messages_failing'],
  users: ['users_failing_source', 'users_failing'],
} as const;

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoSupportInboxThreadAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_inbox_thread_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let threads: Model<SupportThreadDocument>;
    let messages: Model<SupportMessageDocument>;
    let users: Model<User>;
    let broken: MongoSupportInboxThreadAdapter;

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
      for (const [source, view] of Object.values(FAILING)) {
        await connection.db!.createCollection(source);
        await createFailingView(connection, source, view);
      }
      // One model per failing view, each typed outright: a generic helper
      // around `connection.model<T>` sends the type checker into Mongoose's
      // schema inference without end (TS2589).
      const failingThreadsSchema = SupportThreadSchema.clone();
      failingThreadsSchema.set('collection', FAILING.threads[1]);
      const failingMessagesSchema = SupportMessageSchema.clone();
      failingMessagesSchema.set('collection', FAILING.messages[1]);
      const failingUsersSchema = UserSchema.clone();
      failingUsersSchema.set('collection', FAILING.users[1]);
      broken = new MongoSupportInboxThreadAdapter(
        connection.model<SupportThreadDocument>(
          'SupportThreadFailing',
          failingThreadsSchema,
          FAILING.threads[1],
        ),
        connection.model<SupportMessageDocument>(
          'SupportMessageFailing',
          failingMessagesSchema,
          FAILING.messages[1],
        ),
        connection.model<User>(
          'UserFailing',
          failingUsersSchema,
          FAILING.users[1],
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const usersCollection = () => users.collection.name;
    const rawRows = async (name: string): Promise<Row[]> =>
      (await connection.collection(name).find({}).toArray()) as Row[];

    describeSupportInboxThreadPortContract('MongoDB', () => ({
      port: () => new MongoSupportInboxThreadAdapter(threads, messages, users),
      reset: async () => {
        await connection.collection(THREADS).deleteMany({});
        await connection.collection(MESSAGES).deleteMany({});
        await connection.collection(usersCollection()).deleteMany({});
      },
      storeThread: async (row) => {
        await connection
          .collection(THREADS)
          .insertOne({ ...storedThreadRow(row), __v: 0 });
      },
      storeMessage: async (row) => {
        await connection
          .collection(MESSAGES)
          .insertOne({ ...storedMessageRow(row), __v: 0 });
      },
      storeMember: async (row) => {
        await connection
          .collection(usersCollection())
          .insertOne({ ...storedMemberRow(row), __v: 0 });
      },
      storedThreads: async () =>
        inIdOrder((await rawRows(THREADS)).map(readThreadRow)),
      storedMessages: async () =>
        inIdOrder((await rawRows(MESSAGES)).map(readMessageRow)),
      brokenPort: () => broken,
      // A collection validator, as the server's own refusal of one write: code
      // 121, which is not a duplicate key. Reads, and writes that pass it, go on.
      refusingSystemLines: async (run) => {
        await connection.db!.command({
          collMod: MESSAGES,
          validator: { kind: { $ne: 'system' } },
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

    it('keeps the collection names the chat routes always read and wrote', () => {
      expect(threads.collection.name).toBe(THREADS);
      expect(messages.collection.name).toBe(MESSAGES);
      expect(users.collection.name).toBe('users');
    });

    it('holds the keys the contract leans on: one chat per channel and user, one message per channel and provider id, and the message page index', async () => {
      const keys = async (model: Model<never>) =>
        (await model.collection.indexes()).map((index) => ({
          key: index.key,
          unique: index.unique === true,
        }));
      expect(await keys(threads as Model<never>)).toEqual(
        expect.arrayContaining([
          { key: { channel: 1, channel_user_id: 1 }, unique: true },
        ]),
      );
      expect(await keys(messages as Model<never>)).toEqual(
        expect.arrayContaining([
          { key: { channel: 1, provider_message_id: 1 }, unique: true },
          { key: { thread_id: 1, createdAt: 1, _id: 1 }, unique: false },
        ]),
      );
    });
  },
);
