import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { describeUserIdentityPortContract } from './user-identity.port.contract';
import { createFakeUserIdentity } from './testing/fake-user-identity';

/**
 * The identity port's shared contract, run in CI (#6399 Part 6).
 *
 * The MongoDB spec runs the same suite on a real replica set and stays
 * the authority, but it skips in CI. Here the real adapter runs over the
 * in-memory fake, which does not cast Mixed `user_id`.
 */

const HIDDEN = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

function brokenModel(): unknown {
  const fail = async () => {
    throw new Error('database unavailable');
  };
  const model = Object.assign(
    jest.fn().mockImplementation(() => ({ save: fail })),
    {
      findOne: fail,
      updateOne: fail,
      find: () => ({ sort: () => ({ lean: fail }) }),
      deleteMany: fail,
    },
  );
  return model;
}

describe('MongoUserIdentityAdapter on the fake store (CI)', () => {
  const fake = createFakeUserIdentity();

  describeUserIdentityPortContract('fake store', () => ({
    port: () => new MongoUserIdentityAdapter(fake.model as never),
    reset: async () => {
      fake.reset();
    },
    stored: async () =>
      fake.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !HIDDEN.has(key)),
        ),
      ),
    store: async (row) => {
      fake.insert(row);
    },
    brokenPort: () => new MongoUserIdentityAdapter(brokenModel() as never),
  }));
});
