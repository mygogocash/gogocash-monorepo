import { MongoQuestAutoCloseAdapter } from './quest-auto-close.mongo.adapter';
import { describeQuestAutoClosePortContract } from './quest-auto-close.port.contract';
import {
  mongoQuestCatalogInsightsStore,
  questCatalogInsightsMongoUri,
} from './testing/quest-catalog-insights.mongo';

(questCatalogInsightsMongoUri ? describe : describe.skip)(
  'quest auto-close candidates on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof mongoQuestCatalogInsightsStore>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await mongoQuestCatalogInsightsStore('auto_close');
      broken = await mongoQuestCatalogInsightsStore('auto_close', true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (store: typeof clean) =>
      new MongoQuestAutoCloseAdapter(store.models.quest);
    describeQuestAutoClosePortContract('MongoDB', () => ({
      ...clean,
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
    }));
  },
);
