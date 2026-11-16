import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import { describeUserReadPortContract } from './user-read.port.contract';
import { createFakeUserRead } from './testing/fake-user-read';

/**
 * The User read port's shared contract, run in CI (#6399 Part 0).
 *
 * `user-read.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB replica set and stays the authority, but it skips in CI. Here the
 * real adapter runs over the in-memory fake, which casts `_id` the way
 * Mongoose does and no other field.
 */

const STORE_ONLY = new Set(['_id', '__v']);

/** A model whose every read fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    select: () => query,
    maxTimeMS: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy(
    {},
    {
      get: () => () => query,
    },
  );
}

describe('MongoUserReadAdapter on the fake store (CI)', () => {
  const fake = createFakeUserRead();

  describeUserReadPortContract('fake store', () => ({
    port: () => new MongoUserReadAdapter(fake.model as never),
    reset: async () => {
      fake.reset();
    },
    stored: async () =>
      fake.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !STORE_ONLY.has(key)),
        ),
      ),
    store: async (row) => {
      fake.insert(row as never);
    },
    brokenPort: () => new MongoUserReadAdapter(brokenModel() as never),
  }));
});
