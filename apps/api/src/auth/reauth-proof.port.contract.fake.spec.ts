import { describeReauthProofPortContract } from './reauth-proof.port.contract';
import { FakeReauthProof } from './testing/fake-reauth-proof';

/**
 * #6399 Part 5: the re-authentication proof port's shared contract in CI, on
 * the in-memory fake. `reauth-proof.port.contract.mongo.spec.ts` runs the same
 * cases on a real replica set and stays the authority: a case that passes
 * here and fails there means the fake drifted from MongoDB, so fix the fake.
 */
const store = new FakeReauthProof();
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeReauthProofPortContract('fake', {
  port: () => store,
  brokenPort: () => {
    const broken = new FakeReauthProof([]);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return broken;
  },
  reset: async () => {
    store.rows.length = 0;
  },
  seed: async (rows) => {
    store.rows.push(...rows.map((row) => ({ ...row })));
  },
  stored: async () => [...store.rows].sort(byId).map((row) => ({ ...row })),
});
