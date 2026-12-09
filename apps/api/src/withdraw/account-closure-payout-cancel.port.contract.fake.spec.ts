import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { describeAccountClosureCancelPortContract } from './account-closure-payout-cancel.port.contract';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { fakeAccountClosureCancelStore } from './testing/fake-account-closure-cancel-store';

describe('account closure payout cancel on in-memory models', () => {
  const clean = fakeAccountClosureCancelStore();
  const broken = fakeAccountClosureCancelStore(true);

  const adapter = (store: typeof clean) =>
    new MongoAccountClosurePayoutAdapter(
      store.models.user as never,
      store.models.withdraw as never,
      // The cancel never reads the saved methods.
      {} as never,
    );
  const runner = (store: typeof clean) =>
    new MongoTransactionAdapter(store.connection as never);

  describeAccountClosureCancelPortContract('fake', () => ({
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    stored: (name) => clean.stored(name),
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    transactions: () => runner(clean),
    brokenTransactions: () => runner(broken),
  }));
});
