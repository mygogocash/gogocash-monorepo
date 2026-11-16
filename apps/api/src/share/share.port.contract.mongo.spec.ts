import mongoose, { type Connection, type Model } from 'mongoose';

import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoShareAdapter } from './share.mongo.adapter';
import { describeSharePortContract } from './share.port.contract';

/**
 * #6397 Part 1: the share port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoShareAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_share_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let quests: Model<Quest>;
  let brokenQuests: Model<Quest>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    quests = connection.model(Quest.name, QuestSchema);
    await quests.createCollection();
    await createFailingView(
      connection,
      quests.collection.name,
      'quests_failing',
    );
    brokenQuests = connection.model(
      `${Quest.name}Failing`,
      QuestSchema,
      'quests_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeSharePortContract('MongoDB', () => ({
    port: () => new MongoShareAdapter(quests),
    reset: async () => {
      await quests.deleteMany({});
    },
    insertQuest: async (doc) => {
      await quests.collection.insertOne({
        ...doc,
        _id: new mongoose.Types.ObjectId(String(doc._id)),
      });
    },
    freshId: () => new mongoose.Types.ObjectId().toHexString(),
    brokenPort: () => new MongoShareAdapter(brokenQuests),
  }));
});
