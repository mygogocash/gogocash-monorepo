import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { describeQuestRevisionPortContract } from './quest-revision.port.contract';
import {
  mongoQuestCatalogInsightsStore,
  questCatalogInsightsMongoUri,
} from './testing/quest-catalog-insights.mongo';

(questCatalogInsightsMongoUri ? describe : describe.skip)(
  'quest revision reads and writes on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof mongoQuestCatalogInsightsStore>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await mongoQuestCatalogInsightsStore('revision');
      broken = await mongoQuestCatalogInsightsStore('revision', true);
      // The revision writes meet the quests' own unique indexes (#6403 Part 13b-2).
      await clean.models.quest.createIndexes();
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    it('builds the quests collection with its unique indexes', async () => {
      const indexes = await clean.models.quest.collection.indexes();
      expect(clean.models.quest.collection.collectionName).toBe('quests');
      expect(
        indexes
          .filter((index) => index.unique)
          .map(({ key, sparse }) => ({ key, sparse })),
      ).toEqual(
        expect.arrayContaining([
          { key: { revision_request_key: 1 }, sparse: true },
          { key: { publish_request_key: 1 }, sparse: true },
          { key: { revision_of: 1, revision_number: 1 }, sparse: true },
        ]),
      );
    });

    const adapter = (store: typeof clean) =>
      new MongoQuestRevisionAdapter(store.models.quest, store.models.offer);
    describeQuestRevisionPortContract('MongoDB', () => ({
      ...clean,
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
      storedQuests: () => clean.models.quest.collection.find({}).toArray(),
    }));
  },
);
