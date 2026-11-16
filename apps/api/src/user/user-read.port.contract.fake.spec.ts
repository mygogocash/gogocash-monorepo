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
 * One hundred and twenty rows at 50 ms: an unbounded read costs 6 seconds,
 * past both the 2 second market limit and the 5 second GoGoPass limit.
 * The fake does not wait; it fails the read when the limit the adapter
 * sets is below that cost, and answers when the limit is missing or too
 * large to stop it.
 */
const SLOW_ROWS = 120;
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
    sort: () => query,
    limit: () => query,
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

/**
 * List reads use `find()`. The shared slow port only implements `findById`,
 * so these 3 and 5 second limits stay on this stand-in. It costs 6 seconds
 * unless `maxTimeMS` is below that, and it does not wait.
 */
const SLOW_LIST_MS = 6_000;

function slowListModel(): unknown {
  const limitError = Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
  });
  return {
    find() {
      let limit: number | null = null;
      const finish = () => {
        if (limit !== null && limit < SLOW_LIST_MS) {
          return Promise.reject(limitError);
        }
        return Promise.resolve([]);
      };
      const query: Record<string, unknown> = {
        select: () => query,
        sort: () => query,
        limit: () => query,
        maxTimeMS: (ms: number) => {
          limit = ms;
          return query;
        },
        lean: () => query,
        exec: () => finish(),
      };
      return query;
    },
  };
}

describe('admin list reads keep their maxTimeMS on the fake', () => {
  const port = () => new MongoUserReadAdapter(slowListModel() as never);

  it('admin lookup stops a list that costs more than 3 seconds', async () => {
    await expect(
      port().findAdminLookupMembers(
        { kind: 'emailPrefix', values: ['a@'] },
        'all',
      ),
    ).rejects.toMatchObject({ code: 50 });
  });

  it('membership search stops a list that costs more than 5 seconds', async () => {
    await expect(
      port().listMemberIdsBySearchAndMarket(
        { kind: 'emailOrUsername', text: 'a' },
        ['TH'],
      ),
    ).rejects.toMatchObject({ code: 50 });
  });

  it('subscription, tracking, and linked reads set no time limit', async () => {
    const users = port();
    await expect(
      users.filterMemberIdsInScope(
        ['639900000000000000000001'],
        { kind: 'none' },
        'all',
      ),
    ).resolves.toEqual([]);
    await expect(users.listMemberIdsInMarketScope(['TH'])).resolves.toEqual([]);
    await expect(users.listMemberIdsByEmailSearch('a.b', 500)).resolves.toEqual(
      [],
    );
    await expect(
      users.findMembersByLinkedMyCashbackIds(['6399000000000000000000a2']),
    ).resolves.toEqual([]);
  });
});
