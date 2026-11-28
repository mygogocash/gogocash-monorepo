import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.mongo.adapter';
import {
  describeQueuePortContract,
  type QueueCollection,
} from './quest-provisional-score.queue.port.contract';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateSchema,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';

/**
 * #6403 Part 5: the queue port's contract on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Collections carry the schemas' indexes (the unique job and lease keys,
 * the dispatch index), rows go in with the raw `insert` command, and the
 * transaction port is the application's own (`MongoTransactionAdapter`).
 * The broken port reads failing views and writes to views, which refuse.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS: Record<QueueCollection, string> = {
  quests: 'quests',
  conversions: 'conversions',
  jobs: 'quest_provisional_score_jobs',
  leases: 'quest_provisional_score_leases',
  states: 'quest_conversion_score_states',
};

describeLocalMongo(
  'MongoQuestProvisionalScoreQueueAdapter on a real MongoDB (#6403 Part 5)',
  () => {
    jest.setTimeout(60_000);
    const database = `quest_provisional_score_p5_queue_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: {
      conversion: Model<Conversion>;
      quest: Model<Quest>;
      job: Model<QuestProvisionalScoreJob>;
      lease: Model<QuestProvisionalScoreLease>;
      state: Model<QuestConversionScoreState>;
    };
    let broken: MongoQuestProvisionalScoreQueueAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = {
        conversion: connection.model(Conversion.name, ConversionSchema),
        quest: connection.model(Quest.name, QuestSchema),
        job: connection.model(
          QuestProvisionalScoreJob.name,
          QuestProvisionalScoreJobSchema,
        ),
        lease: connection.model(
          QuestProvisionalScoreLease.name,
          QuestProvisionalScoreLeaseSchema,
        ),
        state: connection.model(
          QuestConversionScoreState.name,
          QuestConversionScoreStateSchema,
        ),
      };
      for (const model of Object.values(models) as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      for (const name of Object.values(COLLECTIONS)) {
        await createFailingView(connection, name, `${name}_down`);
      }
      broken = MongoQuestProvisionalScoreQueueAdapter.fromModels({
        conversion: connection.model(
          `${Conversion.name}Down`,
          ConversionSchema,
          'conversions_down',
        ),
        quest: connection.model(
          `${Quest.name}Down`,
          QuestSchema,
          'quests_down',
        ),
        job: connection.model(
          `${QuestProvisionalScoreJob.name}Down`,
          QuestProvisionalScoreJobSchema,
          'quest_provisional_score_jobs_down',
        ),
        lease: connection.model(
          `${QuestProvisionalScoreLease.name}Down`,
          QuestProvisionalScoreLeaseSchema,
          'quest_provisional_score_leases_down',
        ),
        state: connection.model(
          `${QuestConversionScoreState.name}Down`,
          QuestConversionScoreStateSchema,
          'quest_conversion_score_states_down',
        ),
      });
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('reads and writes the collections the schemas name, with their unique keys', async () => {
      expect(models.job.collection.collectionName).toBe(COLLECTIONS.jobs);
      expect(models.lease.collection.collectionName).toBe(COLLECTIONS.leases);
      expect(models.state.collection.collectionName).toBe(COLLECTIONS.states);
      const jobIndexes = await connection
        .collection(COLLECTIONS.jobs)
        .indexes();
      expect(
        jobIndexes.find(
          (index) => index.name === 'uniq_quest_provisional_score_job',
        ),
      ).toMatchObject({
        key: { job_key: 1 },
        unique: true,
      });
      const leaseIndexes = await connection
        .collection(COLLECTIONS.leases)
        .indexes();
      expect(
        leaseIndexes.find(
          (index) => index.name === 'uniq_quest_provisional_score_lease',
        ),
      ).toMatchObject({ key: { lease_key: 1 }, unique: true });
    });

    describeQueuePortContract('MongoDB', () => ({
      port: () => MongoQuestProvisionalScoreQueueAdapter.fromModels(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const name of Object.values(COLLECTIONS)) {
          await connection.collection(name).deleteMany({});
        }
      },
      seed: async (collection, rows) => {
        if (rows.length === 0) return;
        // The raw command answers a refused row in `writeErrors`, not a throw.
        const result = await connection.db!.command({
          insert: COLLECTIONS[collection],
          documents: rows,
          ordered: true,
        });
        if (result.writeErrors?.length) {
          throw new Error(
            `seed refused: ${JSON.stringify(result.writeErrors)}`,
          );
        }
      },
      rows: async (collection) =>
        connection.collection(COLLECTIONS[collection]).find({}).toArray(),
      brokenPort: () => broken,
      isStoreFailure: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        /divide by zero|\$divide|is a view|not allowed on a view|views/i.test(
          error.message,
        ),
    }));
  },
);
