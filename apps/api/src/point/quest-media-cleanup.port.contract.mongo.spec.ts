import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestMediaCleanupAdapter } from './quest-media-cleanup.mongo.adapter';
import { describeQuestMediaCleanupPortContract } from './quest-media-cleanup.port.contract';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  QuestMediaCleanup,
  type QuestMediaCleanupDocument,
  QuestMediaCleanupSchema,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

/**
 * #6403 Part 12a: the quest media clean-up port on a real MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run
 * test:mongo`). The connection builds no index by itself; the journal's
 * unique (`cleanup_key`, `asset.object_key`) fence comes from the port's own
 * `ensureIndexes`, or the server refuses the second row of a race. The broken
 * stores are views whose every read fails on the server and which refuse
 * every write and index build.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TOMBSTONES = 'quest_media_cleanup';
const COMMANDS = 'quest_media_write_commands';
const QUESTS = 'quests';

describeLocalMongo(
  'MongoQuestMediaCleanupAdapter on a real MongoDB (#6403 Part 12a)',
  () => {
    jest.setTimeout(90_000);
    const database = `data_access_quest_media_cleanup_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failing: Connection;
    let tombstones: Model<QuestMediaCleanupDocument>;
    let commands: Model<QuestMediaWriteCommandDocument>;
    let quests: Model<Quest>;
    let broken: MongoQuestMediaCleanupAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      tombstones = connection.model(
        QuestMediaCleanup.name,
        QuestMediaCleanupSchema,
      ) as never;
      commands = connection.model(
        QuestMediaWriteCommand.name,
        QuestMediaWriteCommandSchema,
      ) as never;
      quests = connection.model(Quest.name, QuestSchema) as never;
      for (const model of [tombstones, commands, quests]) {
        await model.createCollection();
      }

      failing = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_f`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      await failing
        .collection('failing_rows')
        .insertOne({ _id: 'seed' } as never);
      for (const name of [TOMBSTONES, COMMANDS, QUESTS]) {
        await createFailingView(failing, 'failing_rows', name);
      }
      broken = new MongoQuestMediaCleanupAdapter(
        failing.model(QuestMediaCleanup.name, QuestMediaCleanupSchema) as never,
        failing.model(
          QuestMediaWriteCommand.name,
          QuestMediaWriteCommandSchema,
        ) as never,
        failing.model(Quest.name, QuestSchema) as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await failing?.dropDatabase().catch(() => undefined);
      await failing?.close();
    });

    it('builds the journal’s unique cleanup-key and object-key fence in quest_media_cleanup', async () => {
      expect(tombstones.collection.name).toBe(TOMBSTONES);
      expect(commands.collection.name).toBe(COMMANDS);
      expect(quests.collection.name).toBe(QUESTS);
      await new MongoQuestMediaCleanupAdapter(
        tombstones,
        commands,
        quests,
      ).ensureIndexes();
      const indexes = await connection.collection(TOMBSTONES).indexes();
      expect(
        indexes.find(
          (index) => index.name === 'cleanup_key_1_asset_object_key_1',
        ),
      ).toMatchObject({
        key: { cleanup_key: 1, 'asset.object_key': 1 },
        unique: true,
      });
    });

    describeQuestMediaCleanupPortContract('MongoDB', () => ({
      port: () =>
        new MongoQuestMediaCleanupAdapter(tombstones, commands, quests),
      brokenPort: () => broken,
      async reset() {
        for (const name of [TOMBSTONES, COMMANDS, QUESTS]) {
          await connection.collection(name).deleteMany({});
        }
      },
      async seed(rows) {
        for (const [name, list] of [
          [TOMBSTONES, rows.tombstones],
          [COMMANDS, rows.commands],
          [QUESTS, rows.quests],
        ] as const) {
          if (list?.length) {
            await connection.collection(name).insertMany(list as never);
          }
        }
      },
      async storedTombstones() {
        return connection
          .collection(TOMBSTONES)
          .find({}, { sort: { _id: 1 } })
          .toArray();
      },
    }));
  },
);
