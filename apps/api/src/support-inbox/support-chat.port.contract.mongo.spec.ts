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
import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import { describeSupportChatPortContract } from './support-chat.port.contract';

/**
 * #6468 Part 4: the member chat port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The
 * collections carry the schema's own indexes, the unique ones included, so a
 * seed the real collections could not hold is refused here, and a duplicate
 * message key is the server's own.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_MESSAGES = 'support_messages_failing';
const FAILING_MESSAGES_SOURCE = 'support_messages_failing_source';

describeLocalMongo('MongoSupportChatAdapter on a real MongoDB (#6468)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_support_chat_${process.pid}_${Date.now()}`;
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
      for (const key of [
        '_id',
        'gogocash_user_id',
        'member_last_read_id',
        'thread_id',
      ]) {
        const value = row[key];
        if (value instanceof Types.ObjectId) out[key] = value.toHexString();
      }
      const context = row.context as
        { ref_id?: Types.ObjectId } | null | undefined;
      if (context && context.ref_id instanceof Types.ObjectId) {
        out.context = { ...context, ref_id: context.ref_id.toHexString() };
      }
      return out;
    });
  }

  describeSupportChatPortContract('MongoDB', () => ({
    port: () => new MongoSupportChatAdapter(threads, messages),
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
        last_inbound_at: row.last_inbound_at ?? row.createdAt,
        ...(row.member_last_read_at !== undefined
          ? { member_last_read_at: row.member_last_read_at }
          : {}),
        ...(row.member_last_read_id !== undefined
          ? {
              member_last_read_id:
                row.member_last_read_id === null
                  ? null
                  : new Types.ObjectId(row.member_last_read_id),
            }
          : {}),
        // Each of these is stored only when the fixture names it.
        ...Object.fromEntries(
          (
            [
              'staff_last_read_at',
              'support_blocked_until',
              'last_message_at',
              'last_auto_ack_at',
              'closed_at',
              'closed_by_admin_id',
              'resolved_via',
              'retain_until',
            ] as const
          )
            .filter((key) => row[key] !== undefined)
            .map((key) => [key, row[key]]),
        ),
        ...(row.support_block !== undefined
          ? {
              support_block:
                row.support_block === null ? null : { ...row.support_block },
            }
          : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        __v: 0,
      });
    },
    storeMessage: async (row) => {
      const doc: Record<string, unknown> = {
        _id: new Types.ObjectId(row._id),
        thread_id: new Types.ObjectId(row.thread_id),
        channel: row.channel,
        provider_message_id: row.provider_message_id,
        direction: row.direction,
        body: row.body,
      };
      for (const key of [
        'sent_by_admin_id',
        'sender_display_name',
        'kind',
        'system_code',
        'system_vars',
        'topic',
        'outcome',
        'delivery_kind',
        'delivery_state',
        'attachment_ids',
        'createdAt',
        'updatedAt',
      ] as const) {
        if (row[key] !== undefined) doc[key] = row[key];
      }
      if (row.context !== undefined) {
        doc.context =
          row.context === null
            ? null
            : {
                type: row.context.type,
                ref_id: new Types.ObjectId(row.context.ref_id),
                ...(row.context.snapshot !== undefined
                  ? { snapshot: row.context.snapshot }
                  : {}),
              };
      }
      await connection.collection(MESSAGES).insertOne({ ...doc, __v: 0 });
    },
    storedThreads: () => stored(THREADS),
    storedMessages: () => stored(MESSAGES),
    brokenPort: () =>
      new MongoSupportChatAdapter(brokenThreads, brokenMessages),
    // A collection validator, as the server's own refusal of one write: code
    // 121, which is not a duplicate key. Reads, and writes that pass it, go on.
    refusing: async (collection, rule, run) => {
      const name = collection === 'threads' ? THREADS : MESSAGES;
      const validator =
        rule === 'everything'
          ? {
              $jsonSchema: {
                bsonType: 'object',
                required: ['no_stored_row_has_this_field'],
              },
            }
          : { [rule.field]: { $ne: rule.value } };
      await connection.db!.command({
        collMod: name,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await connection.db!.command({
          collMod: name,
          validator: {},
          validationLevel: 'off',
        });
      }
    },
  }));

  it('keeps the collection names the chat always wrote to', () => {
    expect(threads.collection.name).toBe(THREADS);
    expect(messages.collection.name).toBe(MESSAGES);
  });

  it('holds the unique keys the contract leans on: one message per channel and provider id, one thread per channel and user', async () => {
    const indexes = async (model: Model<never>) =>
      (await model.collection.indexes()).filter((index) => index.unique);
    const messageKeys = (await indexes(messages as Model<never>)).map(
      (index) => index.key,
    );
    const threadKeys = (await indexes(threads as Model<never>)).map(
      (index) => index.key,
    );
    expect(messageKeys).toContainEqual({ channel: 1, provider_message_id: 1 });
    expect(threadKeys).toContainEqual({ channel: 1, channel_user_id: 1 });
  });
});
