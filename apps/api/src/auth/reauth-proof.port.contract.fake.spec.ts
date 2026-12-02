import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import { describeReauthProofPortContract } from './reauth-proof.port.contract';
import { FakeReauthProofModel } from './testing/fake-reauth-proof';

/**
 * #6399 Part 5: the re-authentication proof port's shared contract in CI, on
 * the shipped `MongoReauthProofAdapter` over an in-memory model that reads
 * every filter as MongoDB does and never casts (fix round 1 of #7385; the
 * pattern is `ads/rewarded-ad-permit.port.contract.fake.spec.ts`). So an
 * adapter change that drops a predicate or swallows an error fails the CI
 * gate, not only `npm run test:mongo`.
 * `reauth-proof.port.contract.mongo.spec.ts` runs the same cases on a real
 * replica set and stays the authority: a case that passes here and fails
 * there means the fake drifted from MongoDB, so fix the fake.
 */
const model = new FakeReauthProofModel();
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeReauthProofPortContract('fake', {
  port: () => new MongoReauthProofAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeReauthProofModel([]);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return new MongoReauthProofAdapter(broken as never);
  },
  reset: async () => {
    model.rows.length = 0;
  },
  seed: async (rows) => {
    model.rows.push(...rows.map((row) => ({ ...row })));
  },
  stored: async () => [...model.rows].sort(byId).map((row) => ({ ...row })),
});
