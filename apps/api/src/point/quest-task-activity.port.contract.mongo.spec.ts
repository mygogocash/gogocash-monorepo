import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { describeQuestTaskActivityPortContract } from './quest-task-activity.port.contract';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from './schemas/quest-task-activity.schema';

/**
 * #6403 Part 2a: the quest task activity port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The collection has the schema's own indexes, the unique `dedupe_key`
 * included, so a seeded row obeys them. A quest id is stored as an ObjectId,
 * as the insights write stores it. The broken store is a view whose every read
 * fails on the server.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTIVITIES = 'quest_task_activities';

describeLocalMongo(
  'MongoQuestTaskActivityAdapter on a real MongoDB (#6403 Part 2a)',
  () => {
    jest.setTimeout(90_000);
    const database = `data_access_quest_task_activity_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failing: Connection;
    let activities: Model<QuestTaskActivity>;
    let brokenActivities: Model<QuestTaskActivity>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      activities = connection.model(
        QuestTaskActivity.name,
        QuestTaskActivitySchema,
      ) as never;
      await activities.createCollection();
      await activities.createIndexes();

      failing = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_f`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      await failing
        .collection('failing_rows')
        .insertOne({ _id: 'seed' } as never);
      await createFailingView(failing, 'failing_rows', ACTIVITIES);
      brokenActivities = failing.model(
        QuestTaskActivity.name,
        QuestTaskActivitySchema,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await failing?.dropDatabase().catch(() => undefined);
      await failing?.close();
    });

    it('reads the quest_task_activities collection, with its unique dedupe key', async () => {
      expect(activities.collection.name).toBe(ACTIVITIES);
      const indexes = await connection.collection(ACTIVITIES).indexes();
      expect(indexes.find((index) => index.key.dedupe_key === 1)?.unique).toBe(
        true,
      );
    });

    describeQuestTaskActivityPortContract('MongoDB', () => ({
      port: () => new MongoQuestTaskActivityAdapter(activities),
      brokenPort: () => new MongoQuestTaskActivityAdapter(brokenActivities),
      reset: async () => {
        await connection.collection(ACTIVITIES).deleteMany({});
      },
      storeActivities: async (rows) => {
        if (rows.length === 0) return;
        await connection.collection(ACTIVITIES).insertMany(
          rows.map((row) => ({
            ...row,
            quest_id: new Types.ObjectId(String(row.quest_id)),
          })) as never,
        );
      },
    }));
  },
);
