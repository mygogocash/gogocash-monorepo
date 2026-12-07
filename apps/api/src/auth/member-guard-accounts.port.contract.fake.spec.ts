import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';
import { describeMemberGuardAccountsPortContract } from './member-guard-accounts.port.contract';
import {
  FakeUserLoginModel,
  storeRefusal,
} from './testing/fake-user-login-model';

/**
 * #6399 Part 10: the member guard's port contract in CI, on the shipped
 * `MongoMemberGuardAccountsAdapter` over an in-memory `User` model that casts
 * each filter with the real schema and reads it as MongoDB does. So an
 * adapter change that drops a predicate, a projection field or `lean`, or
 * swallows an error, fails the CI gate, not only `npm run test:mongo`.
 * `member-guard-accounts.port.contract.mongo.spec.ts` runs the same cases on
 * a real replica set and stays the authority.
 */
const model = new FakeUserLoginModel();

describeMemberGuardAccountsPortContract('fake', {
  port: () => new MongoMemberGuardAccountsAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeUserLoginModel();
    broken.failWith = storeRefusal();
    return new MongoMemberGuardAccountsAdapter(broken as never);
  },
  reset: async () => {
    model.rows.length = 0;
  },
  seed: async (rows) => {
    model.rows.push(...rows.map((row) => ({ ...row })));
  },
});
