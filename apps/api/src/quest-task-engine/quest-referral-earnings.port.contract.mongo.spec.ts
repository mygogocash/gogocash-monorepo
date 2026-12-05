import mongoose, { type Connection } from 'mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoQuestReferralEarningsAdapter } from './quest-referral-earnings.mongo.adapter';
import {
  describeQuestReferralEarningsPortContract,
  type QuestReferralEarningsSeed,
} from './quest-referral-earnings.port.contract';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `quest_referral_earnings_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const models = {
    quest: connection.model(Quest.name, QuestSchema),
    offer: connection.model(Offer.name, OfferSchema),
    user: connection.model(User.name, UserSchema),
    progress: connection.model(QuestTaskProgress.name, QuestTaskProgressSchema),
  };
  const collections = {
    quests: models.quest.collection,
    offers: models.offer.collection,
    users: models.user.collection,
    progress: models.progress.collection,
  };

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    for (const collection of Object.values(collections)) {
      if (broken) {
        // Every read of the view fails on the server (code 2).
        await createFailingView(connection, 'refusal_source', collection.name);
      } else {
        await connection.db!.createCollection(collection.name);
      }
    }
    if (broken) {
      await connection.collection('refusal_source').insertOne({});
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models,
    close,
    async reset() {
      if (broken) return;
      for (const collection of Object.values(collections)) {
        await collection.deleteMany({});
      }
    },
    async seed(seed: QuestReferralEarningsSeed) {
      for (const key of Object.keys(collections) as Array<
        keyof typeof collections
      >) {
        const rows = seed[key] ?? [];
        if (rows.length) await collections[key].insertMany(rows);
      }
    },
  };
}

(uri ? describe : describe.skip)(
  'quest referral earnings reads on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof store>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await store(false);
      broken = await store(true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (side: typeof clean) =>
      new MongoQuestReferralEarningsAdapter(
        side.models.quest,
        side.models.user,
        side.models.progress,
      );
    describeQuestReferralEarningsPortContract('MongoDB', () => ({
      reset: () => clean.reset(),
      seed: (rows) => clean.seed(rows),
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
    }));

    it('reads the collections the report has always read', () => {
      expect([
        clean.models.quest.collection.name,
        clean.models.offer.collection.name,
        clean.models.user.collection.name,
        clean.models.progress.collection.name,
      ]).toStrictEqual(['quests', 'offers', 'users', 'quest_task_progress']);
    });
  },
);
