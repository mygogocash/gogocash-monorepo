import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { describeQuestRevisionPortContract } from './quest-revision.port.contract';
import { fakeQuestRevisionStore } from './testing/quest-revision.fake';

describe('quest revision reads and writes on in-memory collections', () => {
  const clean = fakeQuestRevisionStore();
  const broken = fakeQuestRevisionStore(true);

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
