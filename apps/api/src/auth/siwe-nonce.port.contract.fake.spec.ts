import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { describeSiweNoncePortContract } from './siwe-nonce.port.contract';
import { FakeOneTimeStoreModel } from './testing/fake-one-time-store-model';

/**
 * #6399 Part 11: the SIWE nonce port's shared contract in CI, on the shipped
 * `MongoSiweNonceAdapter` over an in-memory model that reads every filter as
 * MongoDB does and never casts (the pattern of
 * `reauth-proof.port.contract.fake.spec.ts`). So an adapter change that drops
 * a predicate or swallows an error fails the CI gate, not only
 * `npm run test:mongo`. `siwe-nonce.port.contract.mongo.spec.ts` runs the
 * same cases on a real replica set and stays the authority: a case that
 * passes here and fails there means the fake drifted from MongoDB.
 */
const model = new FakeOneTimeStoreModel(['nonce']);
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeSiweNoncePortContract('fake', {
  port: () => new MongoSiweNonceAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeOneTimeStoreModel(['nonce']);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return new MongoSiweNonceAdapter(broken as never);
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
