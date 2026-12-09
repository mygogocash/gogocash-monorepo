import mongoose from 'mongoose';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  brandId,
  offerId,
  questId,
  type CatalogSeed,
} from '../quest-task-catalog.port.contract';
import { Quest, QuestSchema } from '../schemas/quest.schema';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from '../schemas/quest-task-activity.schema';

export const questCatalogInsightsMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI,
);

export async function mongoQuestCatalogInsightsStore(
  suite: string,
  broken = false,
) {
  const connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        questCatalogInsightsMongoUri!,
        `quest_task_${suite}_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const quest = connection.model(Quest.name, QuestSchema);
  const offer = connection.model(Offer.name, OfferSchema);
  const brand = connection.model(Brand.name, BrandSchema);
  const activity = connection.model(
    QuestTaskActivity.name,
    QuestTaskActivitySchema,
  );

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      await connection
        .collection('refusal_source')
        .insertMany([
          { _id: questId },
          { _id: offerId, extra_point: 2 },
          { _id: brandId, brand_name: 'Synthetic' },
        ]);
      for (const name of [
        quest.collection.name,
        offer.collection.name,
        brand.collection.name,
        activity.collection.name,
      ]) {
        await createFailingView(connection, 'refusal_source', name);
      }
    } else {
      await quest.createCollection();
      await offer.createCollection();
      await brand.createCollection();
      await activity.createCollection();
      await activity.createIndexes();
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models: { quest, offer, brand, activity },
    close,
    async reset() {
      await quest.collection.deleteMany({});
      await offer.collection.deleteMany({});
      await brand.collection.deleteMany({});
      await activity.collection.deleteMany({});
    },
    async seed(seed: CatalogSeed) {
      if (seed.quests?.length) await quest.collection.insertMany(seed.quests);
      if (seed.offers?.length) await offer.collection.insertMany(seed.offers);
      if (seed.brands?.length) await brand.collection.insertMany(seed.brands);
    },
    async storedEvents() {
      return activity.collection.find({}).toArray();
    },
    async withActorUniqueness(work: () => Promise<void>) {
      const index = await activity.collection.createIndex(
        { actor_key: 1 },
        { unique: true },
      );
      try {
        await work();
      } finally {
        await activity.collection.dropIndex(index);
      }
    },
  };
}
