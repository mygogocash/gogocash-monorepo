import { MongoQuestAutoCloseAdapter } from './quest-auto-close.mongo.adapter';
import { describeQuestAutoClosePortContract } from './quest-auto-close.port.contract';
import { fakeQuestCatalogInsightsStore } from './testing/quest-catalog-insights.fake';

describe('quest auto-close candidates on in-memory collections', () => {
  const clean = fakeQuestCatalogInsightsStore();
  const broken = fakeQuestCatalogInsightsStore(true);

  afterAll(async () => {
    await clean?.close();
    await broken?.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoQuestAutoCloseAdapter(store.models.quest);
  describeQuestAutoClosePortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
  }));
});
