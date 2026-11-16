import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { describeQuestOutboxPortContract } from './quest-outbox.port.contract';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 1: the QuestOutbox port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoQuestOutboxAdapter on a real MongoDB (#6403)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_quest_outbox_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let outbox: Model<QuestOutbox>;
  let broken: Model<QuestOutbox>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    outbox = connection.model(QuestOutbox.name, QuestOutboxSchema) as never;
    await outbox.createCollection();
    await outbox.createIndexes();
    await createFailingView(
      connection,
      outbox.collection.name,
      'quest_outbox_failing',
    );
    broken = connection.model(
      `${QuestOutbox.name}Failing`,
      QuestOutboxSchema,
      'quest_outbox_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const storedRows = () =>
    connection
      .collection(outbox.collection.name)
      .find({}, { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } })
      .toArray();

  describeQuestOutboxPortContract('MongoDB', () => ({
    port: () => new MongoQuestOutboxAdapter(outbox as never),
    reset: async () => {
      await outbox.deleteMany({});
    },
    stored: storedRows,
    brokenPort: () => new MongoQuestOutboxAdapter(broken as never),
    idOf: async (sourceEventId) => {
      const doc = await connection
        .collection(outbox.collection.name)
        .findOne(
          { source_event_id: sourceEventId },
          { projection: { _id: 1 } },
        );
      if (!doc?._id) {
        throw new Error(`no quest_outbox row for ${sourceEventId}`);
      }
      return doc._id as Types.ObjectId;
    },
  }));

  it('keeps the quest_outbox collection and its unique source-event index', async () => {
    expect(outbox.collection.name).toBe('quest_outbox');
    const indexes = await outbox.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_quest_outbox_source_event',
          key: { source_type: 1, source_event_id: 1 },
          unique: true,
        }),
        expect.objectContaining({
          name: 'quest_outbox_dispatch',
          key: {
            status: 1,
            available_at: 1,
            lease_expires_at: 1,
            createdAt: 1,
          },
        }),
      ]),
    );
  });
});
