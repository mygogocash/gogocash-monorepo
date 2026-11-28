import mongoose, { type Connection, type Model } from 'mongoose';

import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.mongo.adapter';
import {
  describeBoardPortContract,
  type BoardCollection,
} from './quest-provisional-score.board.port.contract';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

/**
 * #6403 Part 5: the board port's contract on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Every collection is created with the schema's indexes, so the server
 * plans each read as it does in production (the rank index orders tied
 * members, the dispatch index lists jobs by status). Rows go in with the
 * raw `insert` command, so a row keeps a null `_id` and lacks what it is
 * stored without. The broken port reads failing views.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS: Record<BoardCollection, string> = {
  quests: 'quests',
  users: 'users',
  projections: 'quest_user_score_projections',
  jobs: 'quest_provisional_score_jobs',
  leases: 'quest_provisional_score_leases',
};

describeLocalMongo(
  'MongoQuestProvisionalScoreBoardAdapter on a real MongoDB (#6403 Part 5)',
  () => {
    jest.setTimeout(60_000);
    const database = `quest_provisional_score_p5_board_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: {
      quest: Model<Quest>;
      projection: Model<QuestUserScoreProjection>;
      job: Model<QuestProvisionalScoreJob>;
      lease: Model<QuestProvisionalScoreLease>;
    };
    let broken: MongoQuestProvisionalScoreBoardAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = {
        quest: connection.model(Quest.name, QuestSchema),
        projection: connection.model(
          QuestUserScoreProjection.name,
          QuestUserScoreProjectionSchema,
        ),
        job: connection.model(
          QuestProvisionalScoreJob.name,
          QuestProvisionalScoreJobSchema,
        ),
        lease: connection.model(
          QuestProvisionalScoreLease.name,
          QuestProvisionalScoreLeaseSchema,
        ),
      };
      const user = connection.model(User.name, UserSchema);
      for (const model of [
        ...Object.values(models),
        user,
      ] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      for (const name of Object.values(COLLECTIONS)) {
        await createFailingView(connection, name, `${name}_down`);
      }
      broken = MongoQuestProvisionalScoreBoardAdapter.fromModels({
        quest: connection.model(
          `${Quest.name}Down`,
          QuestSchema,
          'quests_down',
        ),
        projection: connection.model(
          `${QuestUserScoreProjection.name}Down`,
          QuestUserScoreProjectionSchema,
          'quest_user_score_projections_down',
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
      });
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('reads the collections the schemas name, with the rank and dispatch indexes', async () => {
      expect(models.projection.collection.collectionName).toBe(
        COLLECTIONS.projections,
      );
      expect(models.job.collection.collectionName).toBe(COLLECTIONS.jobs);
      expect(models.lease.collection.collectionName).toBe(COLLECTIONS.leases);
      const projectionIndexes = await connection
        .collection(COLLECTIONS.projections)
        .indexes();
      expect(projectionIndexes.map((index) => index.name)).toEqual(
        expect.arrayContaining(['quest_user_score_rank']),
      );
      const jobIndexes = await connection
        .collection(COLLECTIONS.jobs)
        .indexes();
      expect(jobIndexes.map((index) => index.name)).toEqual(
        expect.arrayContaining(['quest_provisional_score_job_dispatch']),
      );
    });

    describeBoardPortContract('MongoDB', () => ({
      port: () => MongoQuestProvisionalScoreBoardAdapter.fromModels(models),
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
      brokenPort: () => broken,
      isStoreFailure: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        /divide by zero|\$divide/.test(error.message),
    }));
  },
);
