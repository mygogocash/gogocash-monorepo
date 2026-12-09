import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { describeQuestTaskInsightsPortContract } from './quest-task-insights.port.contract';
import { fakeQuestCatalogInsightsStore } from './testing/quest-catalog-insights.fake';

describe('quest task insights on in-memory collections', () => {
  let clean: Awaited<ReturnType<typeof fakeQuestCatalogInsightsStore>>;
  let broken: typeof clean;
  clean = fakeQuestCatalogInsightsStore();
  broken = fakeQuestCatalogInsightsStore(true);

  afterAll(async () => {
    await clean?.close();
    await broken?.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoQuestTaskInsightsAdapter(
      store.models.activity,
      store.models.quest,
    );
  describeQuestTaskInsightsPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
  }));
});
