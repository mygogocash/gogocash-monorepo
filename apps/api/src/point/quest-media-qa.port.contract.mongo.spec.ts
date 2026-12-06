import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestMediaQaAdapter } from './quest-media-qa.mongo.adapter';
import { describeQuestMediaQaPortContract } from './quest-media-qa.port.contract';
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
 * #6403 Part 12c: the quest media QA port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run
 * test:mongo`). The broken stores are views whose every read fails on the
 * server and which refuse every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COMMANDS = 'quest_media_write_commands';
const QUESTS = 'quests';
const TOMBSTONES = 'quest_media_cleanup';

describeLocalMongo(
  'MongoQuestMediaQaAdapter on a real MongoDB (#6403 Part 12c)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let commands: Model<QuestMediaWriteCommandDocument>;
    let quests: Model<Quest>;
    let tombstones: Model<QuestMediaCleanupDocument>;
    let broken: MongoQuestMediaQaAdapter;

    beforeAll(async () => {
      const database = `quest_media_qa_contract_${process.pid}_${Date.now()}`;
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
      quests = connection.model(Quest.name, QuestSchema) as never;
      tombstones = connection.model(
        QuestMediaCleanup.name,
        QuestMediaCleanupSchema,
      ) as never;
      for (const model of [commands, quests, tombstones]) {
        await model.createCollection();
        // The unique fences the API builds at boot (autoIndex is off), so the
        // duplicate refusals under test are the server's own.
        await model.createIndexes();
      }
      await connection.collection('refused_source').insertOne({ seeded: true });
      for (const name of [
        'refused_commands',
        'refused_quests',
        'refused_tombstones',
      ]) {
        await createFailingView(connection, 'refused_source', name);
      }
      broken = new MongoQuestMediaQaAdapter(
        connection.model(
          'RefusedQuestMediaWriteCommand',
          QuestMediaWriteCommandSchema,
          'refused_commands',
        ) as never,
        connection.model(
          'RefusedQuest',
          QuestSchema,
          'refused_quests',
        ) as never,
        connection.model(
          'RefusedQuestMediaCleanup',
          QuestMediaCleanupSchema,
          'refused_tombstones',
        ) as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    describeQuestMediaQaPortContract('MongoDB', () => ({
      port: () => new MongoQuestMediaQaAdapter(commands, quests, tombstones),
      brokenPort: () => broken,
      refusal: (operation) => ({
        name: 'MongoServerError',
        message: expect.stringMatching(
          operation === 'read' ? /divide/i : /view/i,
        ),
      }),
      reset: async () => {
        for (const name of [COMMANDS, QUESTS, TOMBSTONES]) {
          await connection.collection(name).deleteMany({});
        }
      },
      seed: async (rows) => {
        for (const [name, list] of [
          [COMMANDS, rows.commands],
          [QUESTS, rows.quests],
          [TOMBSTONES, rows.tombstones],
        ] as const) {
          if (list?.length) {
            await connection.collection(name).insertMany(list as never[]);
          }
        }
      },
      stored: async () => {
        const read = (name: string) =>
          connection.collection(name).find({}).sort({ _id: 1 }).toArray();
        return {
          commands: await read(COMMANDS),
          quests: await read(QUESTS),
          tombstones: await read(TOMBSTONES),
        };
      },
    }));

    it('stores in quest_media_write_commands, quests and quest_media_cleanup', () => {
      expect(commands.collection.name).toBe(COMMANDS);
      expect(quests.collection.name).toBe(QUESTS);
      expect(tombstones.collection.name).toBe(TOMBSTONES);
    });

    it('builds the unique request key and clean-up fences the server enforces', async () => {
      const uniqueIndexes = async (model: Model<never>) =>
        (await model.collection.indexes())
          .filter((index) => index.unique)
          .map((index) => [index.name, index.key, Boolean(index.sparse)]);

      await expect(uniqueIndexes(commands as never)).resolves.toEqual([
        ['request_key_1', { request_key: 1 }, false],
      ]);
      await expect(uniqueIndexes(tombstones as never)).resolves.toEqual([
        [
          'cleanup_key_1_asset_object_key_1',
          { cleanup_key: 1, 'asset.object_key': 1 },
          false,
        ],
      ]);
      await expect(uniqueIndexes(quests as never)).resolves.toEqual(
        expect.arrayContaining([
          ['revision_request_key_1', { revision_request_key: 1 }, true],
          ['publish_request_key_1', { publish_request_key: 1 }, true],
        ]),
      );
    });

    it('refuses a second command of one request key', async () => {
      await connection
        .collection(COMMANDS)
        .insertOne({ request_key: 'quest-media:qa-unique-fence' });

      await expect(
        connection
          .collection(COMMANDS)
          .insertOne({ request_key: 'quest-media:qa-unique-fence' }),
      ).rejects.toMatchObject({ code: 11000 });
      await connection
        .collection(COMMANDS)
        .deleteMany({ request_key: 'quest-media:qa-unique-fence' });
    });

    /**
     * The single-node replica set has no secondary to answer a read these
     * models send unqualified, so each single read and list answers only
     * through the adapter's explicit primary preference. The counts sent no
     * preference before the move and send none now.
     */
    it('sends every single read and list to the primary', async () => {
      const onSecondary = <T>(name: string, schema: mongoose.Schema<T>) => {
        const clone = schema.clone();
        clone.set('read', 'secondary');
        return connection.model(`Secondary${name}`, clone, name) as never;
      };
      const adapter = new MongoQuestMediaQaAdapter(
        onSecondary(COMMANDS, QuestMediaWriteCommandSchema),
        onSecondary(QUESTS, QuestSchema),
        onSecondary(TOMBSTONES, QuestMediaCleanupSchema),
      );
      const questId = new Types.ObjectId('64030c12c300000000000009');
      const identity = {
        questId,
        qaMarker: 'quest-media-qa:primary-marker',
        requestKey: 'quest-media:qa-primary',
        attemptToken: 'qa-primary-attempt',
        revision: 1,
      };

      await expect(
        Promise.all([
          adapter.commandByRequestKey(identity.requestKey),
          adapter.questOfCommand(
            questId,
            identity.requestKey,
            identity.attemptToken,
          ),
          adapter.qaTombstones('qa-cleanup:primary', questId, 1),
          adapter.committedQaCommand(
            identity.requestKey,
            questId,
            identity.qaMarker,
          ),
          adapter.qaQuest(identity),
        ]),
      ).resolves.toEqual([null, null, [], null, null]);
    });
  },
);
