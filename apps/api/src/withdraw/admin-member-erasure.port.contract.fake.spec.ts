import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminMemberErasureAdapter } from './admin-member-erasure.mongo.adapter';
import { describeAdminMemberErasurePortContract } from './admin-member-erasure.port.contract';
import { fakeAdminMemberErasureStore } from './testing/fake-admin-member-erasure-store';

describe('AdminMemberErasurePort contract on in-memory models', () => {
  const clean = fakeAdminMemberErasureStore();
  const broken = fakeAdminMemberErasureStore(true);

  const adapter = (store: typeof clean) =>
    new MongoAdminMemberErasureAdapter(store.models.userModel as never);
  const runner = (store: typeof clean) =>
    new MongoTransactionAdapter(store.connection as never);

  describeAdminMemberErasurePortContract('fake', () => ({
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    transactions: () => runner(clean),
    brokenTransactions: () => runner(broken),
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    stored: () => clean.stored(),
  }));
});
