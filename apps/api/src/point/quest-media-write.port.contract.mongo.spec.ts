import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import { describeQuestMediaWritePortContract } from './quest-media-write.port.contract';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const collection = 'quest_media_write_commands';
const questCollection = 'quests';

describeLocalMongo(
  'MongoQuestMediaWriteAdapter on a real MongoDB (#6403 Parts 12b-1 and 12b-2)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let commands: Model<QuestMediaWriteCommandDocument>;
    let broken: Model<QuestMediaWriteCommandDocument>;
    let onPrimary: Model<QuestMediaWriteCommandDocument>;
    let quests: Model<Quest>;
    let brokenQuests: Model<Quest>;
    let questsOnPrimary: Model<Quest>;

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
      // #6403 Part 12b-2: the quests the commit, acceptance and recovery read.
      quests = connection.model(Quest.name, QuestSchema) as never;
      await quests.createCollection();
      await createFailingView(connection, 'refused_source', 'refused_quests');
      brokenQuests = connection.model(
        'RefusedQuest',
        QuestSchema,
        'refused_quests',
      ) as never;
      const secondaryQuestSchema = QuestSchema.clone();
      secondaryQuestSchema.set('read', 'secondary');
      questsOnPrimary = connection.model(
        'SecondaryQuest',
        secondaryQuestSchema,
        questCollection,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    describeQuestMediaWritePortContract('MongoDB', () => ({
      port: () => new MongoQuestMediaWriteAdapter(onPrimary, questsOnPrimary),
      brokenPort: () => new MongoQuestMediaWriteAdapter(broken, brokenQuests),
      refusal: (operation) => ({
        name: 'MongoServerError',
        message: expect.stringMatching(
          operation === 'read' ? /divide/i : /view/i,
        ),
      }),
      reset: async () => {
        await connection.collection(collection).deleteMany({});
        await connection.collection(questCollection).deleteMany({});
      },
      seed: async (...rows) => {
        await connection.collection(collection).insertMany(rows);
      },
      stored: () => connection.collection(collection).find({}).toArray(),
      seedQuests: async (...rows) => {
        await connection.collection(questCollection).insertMany(rows);
      },
      storedQuests: () =>
        connection.collection(questCollection).find({}).toArray(),
      transact: async <T>(fn: (tx: TransactionToken) => Promise<T>) => {
        const session = await connection.startSession();
        try {
          let result: T | undefined;
          await session.withTransaction(async () => {
            result = await fn(mongoTokenFor(session));
          });
          return result as T;
        } finally {
          await session.endSession();
        }
      },
    }));

    it('builds the unique request_key_1 index on quest_media_write_commands', async () => {
      expect(commands.collection.name).toBe(collection);
      await new MongoQuestMediaWriteAdapter(commands, quests).ensureIndexes();
      expect(await connection.collection(collection).indexes()).toContainEqual(
        expect.objectContaining({
          name: 'request_key_1',
          key: { request_key: 1 },
          unique: true,
        }),
      );
    });

    /**
     * #6403 Part 12b-2: the quest commit is the media write's transaction
     * site. It writes through the caller's session, so it commits and rolls
     * back with the fence's transaction.
     */
    describe('the quest commit inside the caller transaction', () => {
      const questId = new Types.ObjectId('64030c120000000000000a01');
      const markerId = new Types.ObjectId('64030c120000000000000a02');
      const seeded = {
        _id: questId,
        name: 'Synthetic rollback quest',
        campaign_revision: 2,
        config_revision: 4,
        start_date: new Date('2099-06-01T05:00:00.000Z'),
        publication_status: 'draft',
      };
      const asset = {
        provider: 'r2' as const,
        ownership: 'command-owned' as const,
        owner_key: 'quest-media:rollback-contract',
        owner_attempt_token: 'rollback-attempt',
        url: 'https://media.example/quests/rollback-attempt/banner_en.png',
        bucket: 'media',
        object_key: 'quests/rollback-attempt/banner_en.png',
        sha256: 'd'.repeat(64),
        original_name: 'banner_en.png',
      };
      const commit = {
        questId,
        expectedRevision: 2,
        expectedConfigRevision: 4,
        economicChange: true,
        taskV2EconomicChange: true,
        requireDraftPublication: false,
        requestKey: 'quest-media:rollback-contract',
        attemptToken: 'rollback-attempt',
        questPatch: { name: 'Synthetic rollback quest, edited' },
        assets: [{ role: 'banner_en' as const, asset }],
      };

      async function insideCallerTransaction(
        work: (session: mongoose.ClientSession) => Promise<void>,
      ): Promise<unknown> {
        const session = await connection.startSession();
        try {
          await session.withTransaction(() => work(session));
          return undefined;
        } catch (error) {
          return error;
        } finally {
          await session.endSession();
        }
      }

      beforeEach(async () => {
        await connection.collection(questCollection).deleteMany({});
        await connection.collection('rollback_markers').deleteMany({});
        await connection.collection(questCollection).insertOne(seeded);
        await connection
          .collection('rollback_markers')
          .insertOne({ _id: new Types.ObjectId(), seeded: true });
      });

      it('rolls the committed quest back with the caller transaction, beside a marker row written through the same session', async () => {
        const port = new MongoQuestMediaWriteAdapter(onPrimary, quests);
        const callerAbort = new Error('synthetic caller abort');
        const outcome = await insideCallerTransaction(async (session) => {
          await connection
            .collection('rollback_markers')
            .insertOne({ _id: markerId }, { session });
          const saved = await port.commitQuestMedia(
            commit,
            mongoTokenFor(session),
          );
          expect(saved).toMatchObject({
            campaign_revision: 3,
            config_revision: 5,
          });
          throw callerAbort;
        });
        expect(outcome).toBe(callerAbort);
        expect(
          await connection.collection(questCollection).find({}).toArray(),
        ).toEqual([seeded]);
        expect(
          await connection
            .collection('rollback_markers')
            .countDocuments({ _id: markerId }),
        ).toBe(0);
      });

      it('ends the caller transaction at once on a real duplicate, with nothing committed', async () => {
        const port = new MongoQuestMediaWriteAdapter(onPrimary, quests);
        let runs = 0;
        const outcome = await insideCallerTransaction(async (session) => {
          runs += 1;
          await connection
            .collection('rollback_markers')
            .insertOne({ _id: markerId }, { session });
          await port.commitQuestMedia(
            { ...commit, expectedRevision: 0 },
            mongoTokenFor(session),
          );
        });
        expect(outcome).toBeInstanceOf(DuplicateKeyError);
        expect((outcome as DuplicateKeyError).cause).toMatchObject({
          code: 11000,
        });
        expect(runs).toBe(1);
        expect(
          await connection.collection(questCollection).find({}).toArray(),
        ).toEqual([seeded]);
        expect(
          await connection
            .collection('rollback_markers')
            .countDocuments({ _id: markerId }),
        ).toBe(0);
      });
    });
  },
);
