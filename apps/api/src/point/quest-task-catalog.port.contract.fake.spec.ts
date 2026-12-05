import { MongoQuestTaskCatalogAdapter } from './quest-task-catalog.mongo.adapter';
import { describeQuestTaskCatalogPortContract } from './quest-task-catalog.port.contract';
import { fakeQuestCatalogInsightsStore } from './testing/quest-catalog-insights.fake';

describe('quest task catalog on in-memory collections', () => {
  let clean: Awaited<ReturnType<typeof fakeQuestCatalogInsightsStore>>;
  let broken: typeof clean;
  clean = fakeQuestCatalogInsightsStore();
  broken = fakeQuestCatalogInsightsStore(true);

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
  describeQuestTaskCatalogPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    withoutBrands: () =>
      new MongoQuestTaskCatalogAdapter(clean.models.quest, clean.models.offer),
  }));
});
