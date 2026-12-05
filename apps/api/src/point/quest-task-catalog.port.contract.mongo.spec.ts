import { MongoQuestTaskCatalogAdapter } from './quest-task-catalog.mongo.adapter';
import { describeQuestTaskCatalogPortContract } from './quest-task-catalog.port.contract';
import {
  mongoQuestCatalogInsightsStore,
  questCatalogInsightsMongoUri,
} from './testing/quest-catalog-insights.mongo';

(questCatalogInsightsMongoUri ? describe : describe.skip)(
  'quest task catalog on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof mongoQuestCatalogInsightsStore>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await mongoQuestCatalogInsightsStore('catalog');
      broken = await mongoQuestCatalogInsightsStore('catalog', true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (store: typeof clean) =>
      new MongoQuestTaskCatalogAdapter(
        store.models.quest,
        store.models.offer,
        store.models.brand,
      );
    describeQuestTaskCatalogPortContract('MongoDB', () => ({
      ...clean,
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
      withoutBrands: () =>
        new MongoQuestTaskCatalogAdapter(
          clean.models.quest,
          clean.models.offer,
        ),
    }));
  },
);
