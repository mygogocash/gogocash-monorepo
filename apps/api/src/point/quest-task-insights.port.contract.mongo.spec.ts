import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { describeQuestTaskInsightsPortContract } from './quest-task-insights.port.contract';
import {
  mongoQuestCatalogInsightsStore,
  questCatalogInsightsMongoUri,
} from './testing/quest-catalog-insights.mongo';

(questCatalogInsightsMongoUri ? describe : describe.skip)(
  'quest task insights on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof mongoQuestCatalogInsightsStore>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await mongoQuestCatalogInsightsStore('insights');
      broken = await mongoQuestCatalogInsightsStore('insights', true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (store: typeof clean) =>
      new MongoQuestTaskInsightsAdapter(
        store.models.activity,
        store.models.quest,
      );
    describeQuestTaskInsightsPortContract('MongoDB', () => ({
      ...clean,
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
    }));
  },
);
