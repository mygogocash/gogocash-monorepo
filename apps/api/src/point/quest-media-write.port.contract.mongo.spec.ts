import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import { describeQuestMediaWritePortContract } from './quest-media-write.port.contract';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const collection = 'quest_media_write_commands';

describeLocalMongo(
  'MongoQuestMediaWriteAdapter on a real MongoDB (#6403 Part 12b-1)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let commands: Model<QuestMediaWriteCommandDocument>;
    let broken: Model<QuestMediaWriteCommandDocument>;
    let onPrimary: Model<QuestMediaWriteCommandDocument>;

    beforeAll(async () => {
      const database = `quest_media_write_contract_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 1_500,
        })
        .asPromise();
      commands = connection.model(
        QuestMediaWriteCommand.name,
        QuestMediaWriteCommandSchema,
      ) as never;
      await commands.createCollection();
      await connection.collection('refused_source').insertOne({ seeded: true });
      await createFailingView(connection, 'refused_source', 'refused_commands');
      broken = connection.model(
        'RefusedQuestMediaWriteCommand',
        QuestMediaWriteCommandSchema,
        'refused_commands',
      ) as never;
      // The single-node replica set has no secondary to answer an unqualified
      // read of this model. The adapter's explicit primary preference is required.
      const secondarySchema = QuestMediaWriteCommandSchema.clone();
      secondarySchema.set('read', 'secondary');
      onPrimary = connection.model(
        'SecondaryQuestMediaWriteCommand',
        secondarySchema,
        collection,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    describeQuestMediaWritePortContract('MongoDB', () => ({
      port: () => new MongoQuestMediaWriteAdapter(onPrimary),
      brokenPort: () => new MongoQuestMediaWriteAdapter(broken),
      refusal: (operation) => ({
        name: 'MongoServerError',
        message: expect.stringMatching(
          operation === 'read' ? /divide/i : /view/i,
        ),
      }),
      reset: async () => {
        await connection.collection(collection).deleteMany({});
      },
      seed: async (...rows) => {
        await connection.collection(collection).insertMany(rows);
      },
      stored: () => connection.collection(collection).find({}).toArray(),
    }));

    it('builds the unique request_key_1 index on quest_media_write_commands', async () => {
      expect(commands.collection.name).toBe(collection);
      await new MongoQuestMediaWriteAdapter(commands).ensureIndexes();
      expect(await connection.collection(collection).indexes()).toContainEqual(
        expect.objectContaining({
          name: 'request_key_1',
          key: { request_key: 1 },
          unique: true,
        }),
      );
    });
  },
);
