import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { describeQuestRevisionPortContract } from './quest-revision.port.contract';
import { fakeQuestCatalogInsightsStore } from './testing/quest-catalog-insights.fake';

describe('quest revision reads on in-memory collections', () => {
  const clean = fakeQuestCatalogInsightsStore();
  const broken = fakeQuestCatalogInsightsStore(true);

  afterAll(async () => {
    await clean?.close();
    await broken?.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoQuestRevisionAdapter(store.models.quest, store.models.offer);
  describeQuestRevisionPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
  }));
});
