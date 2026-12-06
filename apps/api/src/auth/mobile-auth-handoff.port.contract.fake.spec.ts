import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { describeMobileAuthHandoffPortContract } from './mobile-auth-handoff.port.contract';
import { FakeOneTimeStoreModel } from './testing/fake-one-time-store-model';

/**
 * #6399 Part 11: the native sign-in hand-off port's shared contract in CI, on
 * the shipped `MongoMobileAuthHandoffAdapter` over an in-memory model that
 * reads every filter as MongoDB does and never casts.
 * `mobile-auth-handoff.port.contract.mongo.spec.ts` runs the same cases on a
 * real replica set and stays the authority.
 */
const model = new FakeOneTimeStoreModel(['code_hash']);
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeMobileAuthHandoffPortContract('fake', {
  port: () => new MongoMobileAuthHandoffAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeOneTimeStoreModel(['code_hash']);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return new MongoMobileAuthHandoffAdapter(broken as never);
  },
  reset: async () => {
    model.rows.length = 0;
  },
  seed: async (rows) => {
    model.rows.push(...rows.map((row) => ({ ...row })));
  },
  stored: async () =>
    [...model.rows].sort(byId).map(({ updatedAt: _u, ...row }) => ({ ...row })),
});
