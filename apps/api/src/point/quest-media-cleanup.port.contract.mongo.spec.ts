import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestMediaCleanupAdapter } from './quest-media-cleanup.mongo.adapter';
import {
  describeQuestMediaCleanupPortContract,
  journalOf,
} from './quest-media-cleanup.port.contract';
import { QUEST_BANNER_FIELDS } from './quest-media.validation';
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

    async function clearAll() {
      for (const name of [TOMBSTONES, COMMANDS, QUESTS]) {
        await connection.collection(name).deleteMany({});
      }
    }

    it('a second journal of one key and object moves updatedAt and nothing else the first stored', async () => {
      await clearAll();
      const adapter = new MongoQuestMediaCleanupAdapter(
        tombstones,
        commands,
        quests,
      );
      await adapter.ensureIndexes();
      await adapter.recordTombstone(journalOf());
      const first = await connection.collection(TOMBSTONES).findOne({});
      // Mongoose stamps `updatedAt` to the millisecond: land the second
      // journal in a later one, or an unchanged stamp looks like a moved one.
      while (Date.now() <= (first!.updatedAt as Date).getTime()) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      await adapter.recordTombstone(journalOf({ payloadHash: 'second-hash' }));

      const second = await connection.collection(TOMBSTONES).findOne({});
      expect(second!.updatedAt.getTime()).toBeGreaterThan(
        first!.updatedAt.getTime(),
      );
      const { updatedAt: _first, ...firstRest } = first!;
      const { updatedAt: _second, ...secondRest } = second!;
      expect(secondRest).toEqual(firstRest);
    });

    it('the four reads ask for the primary, where a plain read of a model that reads from a secondary finds no server', async () => {
      await clearAll();
      const owned = journalOf().asset;
      const url = owned.url;
      await connection.collection(TOMBSTONES).insertOne({
        _id: new Types.ObjectId('64030c12b000000000000001'),
        cleanup_key: journalOf().cleanupKey,
        status: 'pending',
        asset: owned,
      } as never);
      await connection.collection(COMMANDS).insertOne({
        request_key: owned.owner_key,
        attempt_token: owned.owner_attempt_token,
        planned_assets: [{ asset: owned }],
      } as never);
      await connection
        .collection(QUESTS)
        .insertOne({ [QUEST_BANNER_FIELDS[0].key]: url } as never);

      const secondary = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 1_500,
        })
        .asPromise();
      try {
        // Each model's own default read preference is a secondary; only a
        // query that asks for the primary overrides it.
        const onSecondary = <T>(name: string, source: mongoose.Schema) => {
          const schema = source.clone();
          schema.set('read', 'secondary');
          return secondary.model(name, schema) as unknown as Model<T>;
        };
        const cleanupModel = onSecondary<QuestMediaCleanupDocument>(
          QuestMediaCleanup.name,
          QuestMediaCleanupSchema,
        );
        const commandModel = onSecondary<QuestMediaWriteCommandDocument>(
          QuestMediaWriteCommand.name,
          QuestMediaWriteCommandSchema,
        );
        const questModel = onSecondary<Quest>(Quest.name, QuestSchema);
        const onPrimary = new MongoQuestMediaCleanupAdapter(
          cleanupModel,
          commandModel,
          questModel,
        );

        await expect(
          onPrimary.pendingTombstones(journalOf().cleanupKey, undefined, 10),
        ).resolves.toHaveLength(1);
        await expect(onPrimary.ownerCommandHolds(owned)).resolves.toBe(true);
        await expect(onPrimary.questStillReferences(url)).resolves.toBe(true);
        await expect(onPrimary.dueTombstones(10)).resolves.toHaveLength(1);
        // The control: this one-member replica set has no secondary, so a
        // read that does not ask for the primary finds no server.
        for (const plain of [cleanupModel, commandModel, questModel]) {
          await expect(
            (plain as Model<object>).findOne({}).lean(),
          ).rejects.toThrow(/selection|secondary|No server/i);
        }
      } finally {
        await secondary.close();
      }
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
