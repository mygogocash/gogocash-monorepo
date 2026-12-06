import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { describeAccountClosurePayoutPortContract } from './account-closure-payout.port.contract';
import { fakeAccountClosurePayoutStore } from './testing/fake-account-closure-payout-store';

describe('account closure payout plan reads on in-memory collections', () => {
  const clean = fakeAccountClosurePayoutStore();
  const broken = fakeAccountClosurePayoutStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoAccountClosurePayoutAdapter(
      store.models.user,
      store.models.withdraw,
      store.models.withdrawMethod,
    );
  describeAccountClosurePayoutPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
  }));
});
