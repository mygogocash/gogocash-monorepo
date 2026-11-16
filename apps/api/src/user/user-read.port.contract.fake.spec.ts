import { Types } from 'mongoose';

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

const STORE_DOWN = 'database unavailable';

/**
 * Fifty rows at 50 ms: an unbounded market read takes longer than its 2
 * second limit. The fake does not wait; it fails the read when the limit
 * the adapter sets is below that cost, and answers when the limit is
 * missing or too large to stop it.
 */
const SLOW_ROWS = 50;
const SLOW_MS_PER_ROW = 50;
const SLOW_READ_MS = SLOW_ROWS * SLOW_MS_PER_ROW;

function isStoreDownError(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function isTimeLimitError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 50
  );
}

/** A model whose every read fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  const query: Record<string, unknown> = {
    select: () => query,
    maxTimeMS: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      failure().catch(onRejected),
    finally: (onFinally?: () => void) => failure().finally(onFinally),
  };
  return new Proxy(
    {},
    {
      get: () => () => query,
    },
  );
}

/**
 * A market read that is slower than 2 seconds unless `maxTimeMS` stops it.
 * `.catch` works, so a swallowed failure is not this error.
 */
function slowModel(): unknown {
  const limitError = Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
  });
  return {
    findById() {
      let limit: number | null = null;
      const finish = () => {
        if (limit !== null && limit < SLOW_READ_MS) {
          return Promise.reject(limitError);
        }
        return Promise.resolve({
          _id: new Types.ObjectId('639900000000000000000001'),
          market: 'TH',
        });
      };
      const query: Record<string, unknown> = {
        select: () => query,
        maxTimeMS: (ms: number) => {
          limit = ms;
          return query;
        },
        lean: () => query,
        exec: () => finish(),
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => finish().then(onFulfilled, onRejected),
        catch: (onRejected?: (reason: unknown) => unknown) =>
          finish().catch(onRejected),
      };
      return query;
    },
  };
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
    slowPort: () => new MongoUserReadAdapter(slowModel() as never),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_READ_MS,
    isTimeLimitError,
    isStoreDownError,
  }));
});
