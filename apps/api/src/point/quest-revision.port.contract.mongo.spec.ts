import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { describeQuestRevisionPortContract } from './quest-revision.port.contract';
import {
  mongoQuestCatalogInsightsStore,
  questCatalogInsightsMongoUri,
} from './testing/quest-catalog-insights.mongo';

(questCatalogInsightsMongoUri ? describe : describe.skip)(
  'quest revision reads on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof mongoQuestCatalogInsightsStore>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await mongoQuestCatalogInsightsStore('revision');
      broken = await mongoQuestCatalogInsightsStore('revision', true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (store: typeof clean) =>
      new MongoQuestRevisionAdapter(store.models.quest, store.models.offer);
    describeQuestRevisionPortContract('MongoDB', () => ({
      ...clean,
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
    }));
  },
);
