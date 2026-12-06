import { fakeQuestReferralEarningsStore } from './quest-referral-earnings.fake';
import { MongoQuestReferralEarningsAdapter } from './quest-referral-earnings.mongo.adapter';
import { describeQuestReferralEarningsPortContract } from './quest-referral-earnings.port.contract';

describe('quest referral earnings reads on in-memory collections', () => {
  const clean = fakeQuestReferralEarningsStore();
  const broken = fakeQuestReferralEarningsStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoQuestReferralEarningsAdapter(
      store.models.quest,
      store.models.user,
      store.models.progress,
    );
  describeQuestReferralEarningsPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
  }));
});
