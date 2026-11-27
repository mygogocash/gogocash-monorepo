import { MongoAdminMyCashbackUsersAdapter } from './admin-mycashback-users.mongo.adapter';
import { describeAdminMyCashbackUsersPortContract } from './admin-mycashback-users.port.contract';
import {
  FakeMyCashbackUsersStore,
  FakeStoreDown,
  FakeTimeLimit,
  type FakeMode,
} from './testing/fake-admin-mycashback-users-models';

/**
 * #6402 Part 12: the admin MyCashback-users port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its two models, so the
 * adapter's own calls are part of the CI gate;
 * `admin-mycashback-users.port.contract.mongo.spec.ts` runs the same
 * contract on a real replica set.
 */
const store = new FakeMyCashbackUsersStore();

const adapterOn = (mode: FakeMode) => {
  const { accountModel, memberModel } = store.models(mode);
  return new MongoAdminMyCashbackUsersAdapter(
    accountModel as never,
    memberModel as never,
  );
};

describeAdminMyCashbackUsersPortContract('fake models', () => ({
  port: () => adapterOn({ kind: 'working' }),
  reset: async () => store.reset(),
  storeAccounts: async (...rows) => store.insertAccounts(rows),
  storeMembers: async (...rows) => store.insertMembers(rows),
  brokenPort: () => adapterOn({ kind: 'broken' }),
  isStoreFailure: (error) => error instanceof FakeStoreDown,
  slowPort: () => adapterOn({ kind: 'slow', msPerRow: 150 }),
  isTimeLimit: (error) => error instanceof FakeTimeLimit,
}));
